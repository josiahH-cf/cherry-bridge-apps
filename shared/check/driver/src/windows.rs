use std::{thread::sleep, time::Duration};

use windows::{
    Win32::{
        Foundation::{HWND, LPARAM, POINT},
        System::Com::{
            CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
        },
        UI::{
            Accessibility::*,
            Input::KeyboardAndMouse::{
                INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBD_EVENT_FLAGS, KEYBDINPUT,
                KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, MOUSE_EVENT_FLAGS, MOUSEEVENTF_LEFTDOWN,
                MOUSEEVENTF_LEFTUP, MOUSEINPUT, SendInput, VIRTUAL_KEY, VK_A, VK_CONTROL, VK_MENU,
            },
            WindowsAndMessaging::{
                EnumWindows, GA_ROOT, GetAncestor, GetForegroundWindow, GetWindowTextW,
                IsWindowVisible, SetCursorPos, SetForegroundWindow, WindowFromPoint,
            },
        },
    },
    core::{BOOL, Result},
};

use crate::{Answer, Seen};

struct Eyes(IUIAutomation);

impl Eyes {
    fn open() -> Result<Self> {
        // SAFETY: the usual way to start COM, once, on the only thread.
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
            Ok(Self(CoCreateInstance(
                &CUIAutomation,
                None,
                CLSCTX_INPROC_SERVER,
            )?))
        }
    }

    fn window(&self, title: &str) -> Result<Option<IUIAutomationElement>> {
        let found = windows().into_iter().find(|(_, name)| name.trim() == title);
        // SAFETY: a window that has closed since then gives an error.
        found
            .map(|(window, _)| unsafe { self.0.ElementFromHandle(window) })
            .transpose()
    }

    /// The window and everything in it.
    fn inside(&self, title: &str) -> Answer<Vec<IUIAutomationElement>> {
        let window = self.window(title)?.ok_or("there is no such window")?;
        // SAFETY: every call only reads from live COM objects.
        unsafe {
            let found = window.FindAll(TreeScope_Subtree, &self.0.CreateTrueCondition()?)?;
            Ok((0..found.Length()?)
                .map(|i| found.GetElement(i))
                .collect::<Result<_>>()?)
        }
    }
}

/// Every window on the screen with its title.
fn windows() -> Vec<(HWND, String)> {
    extern "system" fn add(window: HWND, found: LPARAM) -> BOOL {
        // SAFETY: `found` is the list below, and it lives until `EnumWindows` has ended.
        unsafe {
            let found = &mut *(found.0 as *mut Vec<(HWND, String)>);
            let mut title = [0; 512];
            let length = GetWindowTextW(window, &mut title) as usize;
            if length > 0 && IsWindowVisible(window).as_bool() {
                found.push((window, String::from_utf16_lossy(&title[..length])));
            }
        }
        true.into()
    }
    let mut found = Vec::new();
    // SAFETY: as above.
    let _ = unsafe { EnumWindows(Some(add), LPARAM(&raw mut found as isize)) };
    found
}

/// A `&` marks the letter that works with the Alt key. Nobody sees it.
fn name(element: &IUIAutomationElement) -> String {
    // SAFETY: only reads.
    unsafe { element.CurrentName() }
        .map(|name| name.to_string().replace('&', ""))
        .unwrap_or_default()
}

fn kind(element: &IUIAutomationElement) -> UIA_CONTROLTYPE_ID {
    // SAFETY: only reads.
    unsafe { element.CurrentControlType() }.unwrap_or_default()
}

fn enabled(element: &IUIAutomationElement) -> bool {
    // SAFETY: only reads.
    unsafe { element.CurrentIsEnabled() }.is_ok_and(|yes| yes.as_bool())
}

fn text(element: &IUIAutomationElement) -> Option<String> {
    // SAFETY: only reads.
    unsafe {
        element
            .GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
            .and_then(|pattern| pattern.CurrentValue())
            .map(|value| value.to_string())
            .ok()
    }
}

pub fn see(title: &str) -> Answer<Option<Vec<Seen>>> {
    let eyes = Eyes::open()?;
    if eyes.window(title)?.is_none() {
        return Ok(None);
    }
    let inside = eyes.inside(title)?;
    let seen = inside.iter().map(|element| {
        let kind = kind(element);
        // SAFETY: only reads.
        let role = unsafe { element.CurrentLocalizedControlType() };
        Seen {
            role: role.map(|role| role.to_string()).unwrap_or_default(),
            name: name(element),
            value: (kind == UIA_EditControlTypeId)
                .then(|| text(element))
                .flatten(),
            enabled: enabled(element),
        }
    });
    Ok(Some(seen.collect()))
}

pub fn press(title: &str, wanted: &str) -> Answer<()> {
    let eyes = Eyes::open()?;
    let found = eyes
        .inside(title)?
        .into_iter()
        .find(|e| {
            let pressed = [
                UIA_ButtonControlTypeId,
                UIA_RadioButtonControlTypeId,
                UIA_CheckBoxControlTypeId,
                UIA_HyperlinkControlTypeId,
            ];
            pressed.contains(&kind(e)) && name(e).trim() == wanted && enabled(e)
        })
        .ok_or_else(|| format!("nothing named “{wanted}” can be pressed"))?;
    let window = eyes.window(title)?.ok_or("there is no such window")?;
    if click(&window, &found)? {
        return Ok(());
    }
    // Something covers it, or it is outside of the screen. A screen reader can still press it.
    // SAFETY: the patterns belong to a live element.
    unsafe {
        if let Ok(button) =
            found.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId)
        {
            button.Invoke()?;
        } else if let Ok(option) = found
            .GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId)
        {
            option.Select()?;
        } else {
            found
                .GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId)?
                .Toggle()?;
        }
    }
    Ok(())
}

/// Bring a window to the front.
fn to_front(window: HWND) {
    // SAFETY: a window that has closed since then only gives an error.
    unsafe {
        if GetForegroundWindow() != window {
            // Windows lets a program do this only after a key was pressed.
            keys(&[(VK_MENU, false), (VK_MENU, true)]);
            let _ = SetForegroundWindow(window);
            sleep(Duration::from_millis(400));
        }
    }
}

/// Click in the middle of it with the mouse. Returns false when a person couldn't do that.
fn click(window: &IUIAutomationElement, element: &IUIAutomationElement) -> Result<bool> {
    // SAFETY: it only asks where things are, and moves the mouse there.
    unsafe {
        let window = window.CurrentNativeWindowHandle()?;
        to_front(window);
        let place = element.CurrentBoundingRectangle()?;
        let middle = POINT {
            x: (place.left + place.right) / 2,
            y: (place.top + place.bottom) / 2,
        };
        let seen = place.right > place.left && place.bottom > place.top;
        if !seen || GetAncestor(WindowFromPoint(middle), GA_ROOT) != window {
            return Ok(false);
        }
        SetCursorPos(middle.x, middle.y)?;
    }
    sleep(Duration::from_millis(150));
    send(&[mouse(MOUSEEVENTF_LEFTDOWN)]);
    sleep(Duration::from_millis(60));
    send(&[mouse(MOUSEEVENTF_LEFTUP)]);
    Ok(true)
}

pub fn type_text(title: &str, wanted: &str) -> Answer<()> {
    let eyes = Eyes::open()?;
    let window = eyes.window(title)?.ok_or("there is no such window")?;
    let field = eyes
        .inside(title)?
        .into_iter()
        .find(|e| kind(e) == UIA_EditControlTypeId && enabled(e))
        .ok_or("there is no text field")?;
    click(&window, &field)?;
    // SAFETY: the element is alive. The keys go to the window in front, which is this one now.
    unsafe { field.SetFocus()? };
    sleep(Duration::from_millis(500));
    keys(&[
        (VK_CONTROL, false),
        (VK_A, false),
        (VK_A, true),
        (VK_CONTROL, true),
    ]);
    for letter in wanted.encode_utf16() {
        send(&[
            key(VIRTUAL_KEY(0), letter, KEYEVENTF_UNICODE),
            key(VIRTUAL_KEY(0), letter, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP),
        ]);
        sleep(Duration::from_millis(30));
    }
    sleep(Duration::from_millis(300));
    if text(&field).as_deref() != Some(wanted) {
        return Err(format!("the field now says {:?}", text(&field)).into());
    }
    Ok(())
}

fn mouse(flags: MOUSE_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dwFlags: flags,
                ..Default::default()
            },
        },
    }
}

fn key(code: VIRTUAL_KEY, letter: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: code,
                wScan: letter,
                dwFlags: flags,
                ..Default::default()
            },
        },
    }
}

/// Each key with `true` when it goes up again.
fn keys(steps: &[(VIRTUAL_KEY, bool)]) {
    let steps: Vec<INPUT> = steps
        .iter()
        .map(|&(code, up)| {
            key(
                code,
                0,
                if up {
                    KEYEVENTF_KEYUP
                } else {
                    Default::default()
                },
            )
        })
        .collect();
    send(&steps);
}

fn send(steps: &[INPUT]) {
    // SAFETY: the slice and the size of its items are right.
    unsafe { SendInput(steps, size_of::<INPUT>() as i32) };
}

pub fn sign_in(_: &str, _: &str, _: &str) -> Answer<String> {
    Err("Windows is never asked for its owner here".into())
}

pub fn close(title: &str) -> Answer<()> {
    let eyes = Eyes::open()?;
    let window = eyes.window(title)?.ok_or("there is no such window")?;
    // SAFETY: the pattern belongs to a live window.
    unsafe {
        window
            .GetCurrentPatternAs::<IUIAutomationWindowPattern>(UIA_WindowPatternId)?
            .Close()?;
    }
    Ok(())
}

pub fn list() -> Answer<Vec<String>> {
    Ok(windows().into_iter().map(|(_, title)| title).collect())
}
