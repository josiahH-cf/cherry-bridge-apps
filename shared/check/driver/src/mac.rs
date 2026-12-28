use std::{thread::sleep, time::Duration};

use core_foundation::{
    array::CFArray,
    base::{CFGetTypeID, CFType, CFTypeRef, TCFType},
    boolean::CFBoolean,
    dictionary::CFDictionary,
    number::CFNumber,
    string::{CFString, CFStringRef},
};
use core_graphics::{
    event::{CGEvent, CGEventFlags, CGEventTapLocation},
    event_source::{CGEventSource, CGEventSourceStateID},
    window::{copy_window_info, kCGNullWindowID, kCGWindowListOptionAll},
};

use crate::{Answer, Seen};

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrusted() -> bool;
    fn AXUIElementCreateApplication(process: i32) -> CFTypeRef;
    fn AXUIElementCopyAttributeValue(
        element: CFTypeRef,
        attribute: CFStringRef,
        value: *mut CFTypeRef,
    ) -> i32;
    fn AXUIElementSetAttributeValue(
        element: CFTypeRef,
        attribute: CFStringRef,
        value: CFTypeRef,
    ) -> i32;
    fn AXUIElementPerformAction(element: CFTypeRef, action: CFStringRef) -> i32;
    fn AXUIElementSetMessagingTimeout(element: CFTypeRef, seconds: f32) -> i32;
}

/// More than any window of ours has. It ends the search in one that never ends.
const MOST: usize = 4000;

struct Element(CFType);

impl Element {
    fn get(&self, attribute: &str) -> Option<CFType> {
        let mut value: CFTypeRef = std::ptr::null();
        // SAFETY: the element is alive, and a value that comes back belongs to us.
        unsafe {
            let answer = AXUIElementCopyAttributeValue(
                self.0.as_CFTypeRef(),
                CFString::new(attribute).as_concrete_TypeRef(),
                &mut value,
            );
            (answer == 0 && !value.is_null()).then(|| CFType::wrap_under_create_rule(value))
        }
    }

    fn text(&self, attribute: &str) -> Option<String> {
        let text = self.get(attribute)?.downcast::<CFString>()?.to_string();
        (!text.is_empty()).then_some(text)
    }

    fn many(&self, attribute: &str) -> Vec<Element> {
        let Some(value) = self.get(attribute) else {
            return Vec::new();
        };
        // SAFETY: the type is checked first, and the array keeps its items alive while we copy them.
        unsafe {
            if CFGetTypeID(value.as_CFTypeRef()) != CFArray::<CFType>::type_id() {
                return Vec::new();
            }
            CFArray::<CFType>::wrap_under_get_rule(value.as_CFTypeRef().cast())
                .iter()
                .map(|item| Element(item.clone()))
                .collect()
        }
    }

    fn role(&self) -> String {
        self.text("AXRole").unwrap_or_default()
    }

    fn name(&self) -> String {
        self.text("AXTitle")
            .or_else(|| self.text("AXDescription"))
            .or_else(|| {
                (self.role() == "AXStaticText")
                    .then(|| self.text("AXValue"))
                    .flatten()
            })
            .unwrap_or_default()
    }

    fn enabled(&self) -> bool {
        self.get("AXEnabled")
            .and_then(|value| value.downcast::<CFBoolean>())
            .is_none_or(|value| value == CFBoolean::true_value())
    }

    fn is_field(&self) -> bool {
        ["AXTextArea", "AXTextField"].contains(&self.role().as_str())
    }

    /// A field for a password shows only dots.
    fn is_secret(&self) -> bool {
        self.text("AXSubrole").as_deref() == Some("AXSecureTextField")
    }

    fn set(&self, attribute: &str, value: CFTypeRef) -> i32 {
        // SAFETY: the element, the name and the value are alive.
        unsafe {
            AXUIElementSetAttributeValue(
                self.0.as_CFTypeRef(),
                CFString::new(attribute).as_concrete_TypeRef(),
                value,
            )
        }
    }

    fn switch_on(&self, attribute: &str) -> i32 {
        self.set(attribute, CFBoolean::true_value().as_CFTypeRef())
    }

    fn act(&self, action: &str) -> i32 {
        // SAFETY: the element and the name are alive.
        unsafe {
            AXUIElementPerformAction(
                self.0.as_CFTypeRef(),
                CFString::new(action).as_concrete_TypeRef(),
            )
        }
    }

    fn press(&self) -> Answer<()> {
        let answer = self.act("AXPress");
        // A button that closes its own program can't answer any more (-25204).
        if answer == 0 || answer == -25204 {
            Ok(())
        } else {
            Err(format!("pressing it answered {answer}").into())
        }
    }
}

/// The name and the process of everything that has a window.
fn programs() -> Vec<(String, i32)> {
    let Some(windows) = copy_window_info(kCGWindowListOptionAll, kCGNullWindowID) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for window in windows.iter() {
        // SAFETY: the system documents each item as such a dictionary.
        let window: CFDictionary<CFString, CFType> =
            unsafe { CFDictionary::wrap_under_get_rule((*window).cast()) };
        let name = window
            .find(CFString::from_static_string("kCGWindowOwnerName"))
            .and_then(|name| name.downcast::<CFString>());
        let process = window
            .find(CFString::from_static_string("kCGWindowOwnerPID"))
            .and_then(|process| process.downcast::<CFNumber>())
            .and_then(|process| process.to_i32());
        if let (Some(name), Some(process)) = (name, process) {
            let program = (name.to_string(), process);
            if !found.contains(&program) {
                found.push(program);
            }
        }
    }
    found
}

fn program(name: &str) -> Answer<Option<Element>> {
    // SAFETY: it only asks.
    if !unsafe { AXIsProcessTrusted() } {
        return Err("this Mac doesn't let the driver use other programs".into());
    }
    let Some((_, process)) = programs().into_iter().find(|(owner, _)| owner == name) else {
        return Ok(None);
    };
    // SAFETY: what comes back belongs to us.
    unsafe {
        let element = AXUIElementCreateApplication(process);
        AXUIElementSetMessagingTimeout(element, 10.0);
        Ok(Some(Element(CFType::wrap_under_create_rule(element))))
    }
}

/// Everything in the windows of a program.
fn inside(program: &Element) -> Vec<Element> {
    let mut waiting = program.many("AXWindows");
    waiting.reverse();
    let mut found = Vec::new();
    while let Some(element) = waiting.pop() {
        let mut children = element.many("AXChildren");
        children.reverse();
        waiting.append(&mut children);
        found.push(element);
        if found.len() > MOST {
            break;
        }
    }
    found
}

pub fn see(name: &str) -> Answer<Option<Vec<Seen>>> {
    let Some(program) = program(name)? else {
        return Ok(None);
    };
    let seen = inside(&program);
    if seen.is_empty() {
        return Ok(None);
    }
    let seen = seen.iter().map(|element| Seen {
        role: element.role(),
        name: element.name(),
        value: (element.is_field() && !element.is_secret())
            .then(|| element.text("AXValue").unwrap_or_default()),
        enabled: element.enabled(),
    });
    Ok(Some(seen.collect()))
}

pub fn press(name: &str, wanted: &str) -> Answer<()> {
    let program = program(name)?.ok_or("there is no such program")?;
    inside(&program)
        .into_iter()
        .find(|element| {
            ["AXButton", "AXCheckBox", "AXRadioButton", "AXLink"].contains(&element.role().as_str())
                && element.name().trim() == wanted
                && element.enabled()
        })
        .ok_or_else(|| format!("nothing named “{wanted}” can be pressed"))?
        .press()
}

/// Bring the first thing with this text into sight.
pub fn show(name: &str, wanted: &str) -> Answer<()> {
    let program = program(name)?.ok_or("there is no such program")?;
    let found = inside(&program)
        .into_iter()
        .find(|element| element.name().contains(wanted))
        .ok_or_else(|| format!("nothing says “{wanted}”"))?;
    let answer = found.act("AXScrollToVisible");
    sleep(Duration::from_millis(300));
    if answer == 0 {
        Ok(())
    } else {
        Err(format!("scrolling to it answered {answer}").into())
    }
}

/// Type into the field with this name, or into the first one.
pub fn type_text(name: &str, wanted: &str, field: Option<&str>) -> Answer<()> {
    let program = program(name)?.ok_or("there is no such program")?;
    let field = inside(&program)
        .into_iter()
        .find(|element| {
            let right = field.is_none_or(|field| element.name().trim() == field);
            element.is_field() && element.enabled() && right
        })
        .ok_or("there is no such text field")?;
    program.switch_on("AXFrontmost");
    sleep(Duration::from_millis(500));
    field.switch_on("AXFocused");
    sleep(Duration::from_millis(500));

    // The A key with Command chooses everything that is there already.
    const A: u16 = 0;
    key(A, None, CGEventFlags::CGEventFlagCommand)?;
    for letter in wanted.chars() {
        key(A, Some(letter), CGEventFlags::CGEventFlagNull)?;
    }
    sleep(Duration::from_millis(500));
    let now = field.text("AXValue");
    if now.as_deref() != Some(wanted) {
        return Err(format!("the field now says {now:?}").into());
    }
    Ok(())
}

/// The keys of a normal keyboard for small letters and digits. A field for a password can look at
/// the key itself, and not at the letter that a program says it stands for.
const KEYS: [(char, u16); 36] = [
    ('a', 0),
    ('b', 11),
    ('c', 8),
    ('d', 2),
    ('e', 14),
    ('f', 3),
    ('g', 5),
    ('h', 4),
    ('i', 34),
    ('j', 38),
    ('k', 40),
    ('l', 37),
    ('m', 46),
    ('n', 45),
    ('o', 31),
    ('p', 35),
    ('q', 12),
    ('r', 15),
    ('s', 1),
    ('t', 17),
    ('u', 32),
    ('v', 9),
    ('w', 13),
    ('x', 7),
    ('y', 16),
    ('z', 6),
    ('0', 29),
    ('1', 18),
    ('2', 19),
    ('3', 20),
    ('4', 21),
    ('5', 23),
    ('6', 22),
    ('7', 26),
    ('8', 28),
    ('9', 25),
];
const RETURN: u16 = 36;

/// Go to a field, empty it, and press the keys for a word of small letters and digits.
fn press_keys(field: &Element, word: &str) -> Answer<()> {
    field.switch_on("AXFocused");
    sleep(Duration::from_millis(500));
    // Every text field of a Mac knows these two: go to the start, and delete the rest.
    const A: u16 = 0;
    const K: u16 = 40;
    key(A, None, CGEventFlags::CGEventFlagControl)?;
    key(K, None, CGEventFlags::CGEventFlagControl)?;
    for letter in word.chars() {
        let (_, code) = KEYS
            .iter()
            .find(|(known, _)| *known == letter)
            .ok_or("only small letters and digits")?;
        key(*code, None, CGEventFlags::CGEventFlagNull)?;
    }
    sleep(Duration::from_millis(500));
    Ok(())
}

/// Put a name and a password into the question of the Mac, and agree. Returns what can be said about
/// it afterwards, without the password.
pub fn sign_in(window: &str, name: &str, secret: &str) -> Answer<String> {
    let program = program(window)?.ok_or("there is no such program")?;
    let (secrets, names): (Vec<_>, Vec<_>) = inside(&program)
        .into_iter()
        .filter(Element::is_field)
        .partition(Element::is_secret);
    let password = secrets.first().ok_or("it asks for no password")?;
    if let Some(field) = names.first() {
        let says = || field.text("AXValue");
        if says().as_deref() != Some(name) {
            press_keys(field, name)?;
        }
        if says().as_deref() != Some(name) {
            // Another window had the keyboard.
            program.switch_on("AXFrontmost");
            sleep(Duration::from_millis(500));
            press_keys(field, name)?;
        }
        if says().as_deref() != Some(name) {
            return Err(format!("the name now says {:?}", says()).into());
        }
    }
    press_keys(password, secret)?;
    let dots = password.text("AXValue").map(|dots| dots.chars().count());
    let focused = password
        .get("AXFocused")
        .and_then(|value| value.downcast::<CFBoolean>())
        .is_some_and(|value| value == CFBoolean::true_value());
    key(RETURN, None, CGEventFlags::CGEventFlagNull)?;
    Ok(format!(
        "{} of {} letters arrived, the field had the keyboard: {focused}",
        dots.map_or("an unknown number".into(), |dots| dots.to_string()),
        secret.chars().count()
    ))
}

fn key(code: u16, letter: Option<char>, flags: CGEventFlags) -> Answer<()> {
    let source = CGEventSource::new(CGEventSourceStateID::HIDSystemState)
        .map_err(|()| "the keyboard can't be used")?;
    for down in [true, false] {
        let event = CGEvent::new_keyboard_event(source.clone(), code, down)
            .map_err(|()| "the keyboard can't be used")?;
        event.set_flags(flags);
        if let Some(letter) = letter {
            event.set_string(letter.encode_utf8(&mut [0; 4]));
        }
        event.post(CGEventTapLocation::HID);
        sleep(Duration::from_millis(40));
    }
    Ok(())
}

pub fn close(name: &str) -> Answer<()> {
    let program = program(name)?.ok_or("there is no such program")?;
    for window in program.many("AXWindows") {
        if let Some(button) = window.get("AXCloseButton") {
            return Element(button).press();
        }
    }
    Err("it has no window that can be closed".into())
}

pub fn list() -> Answer<Vec<String>> {
    Ok(programs().into_iter().map(|(name, _)| name).collect())
}
