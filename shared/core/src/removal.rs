//! What belongs to an app on a person's computer, and what stays when they keep their data.
//!
//! On Windows the uninstaller removes it (`shared/windows/hooks.nsh`).

use std::{
    fs,
    path::{Path, PathBuf},
};

/// Everything outside the app itself that has to go from a Mac.
pub fn mac_places(home: &Path, bundle_id: &str, keep_data: bool) -> Vec<PathBuf> {
    let library = home.join("Library");
    let mut places = vec![
        library.join("Caches").join(bundle_id),
        library.join("HTTPStorages").join(bundle_id),
        library
            .join("HTTPStorages")
            .join(format!("{bundle_id}.binarycookies")),
        library.join("Logs").join(bundle_id),
        library
            .join("Preferences")
            .join(format!("{bundle_id}.plist")),
        library
            .join("Saved Application State")
            .join(format!("{bundle_id}.savedState")),
        library.join("WebKit").join(bundle_id),
    ];
    if !keep_data {
        places.push(library.join("Application Support").join(bundle_id));
    }
    places
}

/// A small script for a Mac's own shell. It waits for the process `$1` to end, forgets the settings
/// of the app `$2`, and removes the other paths. WebKit works for the app in programs of its own,
/// with caches like `com.apple.WebKit.GPU+<app>`. They end a little later, so it cleans up twice.
pub const MAC_AFTER_CLOSING: &str = r#"
app=$1 id=$2
shift 2
while kill -0 "$app" 2>/dev/null; do sleep 0.2; done
for pass in 1 2; do
  sleep 1.5
  defaults delete "$id" >/dev/null 2>&1
  rm -rf -- "$@"
  for kind in CACHE TEMP; do
    folder=$(getconf "DARWIN_USER_${kind}_DIR")
    [ -d "$folder" ] && rm -rf -- "${folder%/}/$id" "${folder%/}"/*"+$id"
  done
done
exit 0
"#;

/// The `.app` that a program runs from, or `None` when it isn't inside one.
pub fn mac_bundle(program: &Path) -> Option<PathBuf> {
    let bundle = program.parent()?.parent()?.parent()?;
    let inside = program.parent()?.ends_with("Contents/MacOS");
    (inside && bundle.extension()? == "app").then(|| bundle.to_path_buf())
}

/// Does the app still run from the disk image, or from the place where a Mac puts such an app?
/// It can't be updated or removed there.
pub fn mac_not_installed(program: &Path) -> bool {
    program.starts_with("/Volumes")
        || program
            .components()
            .any(|c| c.as_os_str() == "AppTranslocation")
}

/// Remove the installers of earlier updates, which Windows leaves in the folder for temporary
/// files. Returns true when none is left.
pub fn clear_old_installers(temporary: &Path, app_name: &str) -> bool {
    let start = format!("{app_name}-");
    let Ok(entries) = fs::read_dir(temporary) else {
        return true;
    };
    let mut clear = true;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let ours = name
            .to_str()
            .and_then(|name| name.strip_prefix(&start))
            .is_some_and(|rest| rest.contains("-updater-"));
        if ours {
            clear &= fs::remove_dir_all(entry.path()).is_ok();
        }
    }
    clear
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "ai.cherrybridge.testapp";

    #[test]
    fn keeping_the_data_leaves_only_the_data() {
        let home = Path::new("/Users/test");
        let data = home.join("Library/Application Support").join(ID);
        let keep = mac_places(home, ID, true);
        let delete = mac_places(home, ID, false);
        assert!(!keep.contains(&data));
        assert!(delete.contains(&data));
        assert_eq!(delete.len(), keep.len() + 1);
        for place in delete {
            assert!(place.to_str().unwrap().contains(ID), "{place:?} isn't ours");
        }
    }

    /// The real script, in a home folder made for this test. Only the two programs that other
    /// computers don't have are played here.
    #[cfg(unix)]
    #[test]
    fn a_mac_keeps_nothing_after_delete() {
        use std::{os::unix::fs::PermissionsExt, process::Command};

        let place = tempfile::tempdir().unwrap();
        let at = |path: &str| place.path().join(path);
        let tools = at("tools");
        fs::create_dir_all(&tools).unwrap();
        for (name, script) in [
            ("getconf", format!("echo {}/$1/", place.path().display())),
            (
                "defaults",
                format!("echo $* > {}", at("forgotten").display()),
            ),
        ] {
            fs::write(tools.join(name), format!("#!/bin/sh\n{script}\n")).unwrap();
            fs::set_permissions(tools.join(name), fs::Permissions::from_mode(0o755)).unwrap();
        }
        let ours = [
            format!("DARWIN_USER_CACHE_DIR/{ID}"),
            format!("DARWIN_USER_CACHE_DIR/com.apple.WebKit.GPU+{ID}"),
            format!("DARWIN_USER_TEMP_DIR/com.apple.WebKit.WebContent+{ID}"),
            format!("Library/WebKit/{ID}"),
            format!("Library/Application Support/{ID}"),
            "away.app".to_owned(),
        ];
        let others = [
            "DARWIN_USER_CACHE_DIR/com.apple.WebKit.GPU+ai.cherrybridge.meter",
            "DARWIN_USER_TEMP_DIR/something",
            "Library/Application Support/ai.cherrybridge.meter",
        ];
        for path in ours.iter().map(String::as_str).chain(others) {
            fs::create_dir_all(at(path)).unwrap();
        }

        let mut app = Command::new("sleep").arg("0.5").spawn().unwrap();
        let mut script = Command::new("/bin/sh")
            .args(["-c", MAC_AFTER_CLOSING, "sh", &app.id().to_string(), ID])
            .arg(at("away.app"))
            .args(mac_places(place.path(), ID, false))
            .env(
                "PATH",
                format!("{}:{}", tools.display(), std::env::var("PATH").unwrap()),
            )
            .spawn()
            .unwrap();
        app.wait().unwrap();
        assert!(script.wait().unwrap().success());

        let left: Vec<_> = ours.iter().filter(|path| at(path).exists()).collect();
        assert!(left.is_empty(), "still there: {left:?}");
        assert!(others.iter().all(|path| at(path).exists()));
        assert_eq!(
            fs::read_to_string(at("forgotten")).unwrap().trim(),
            format!("delete {ID}")
        );
    }

    #[test]
    fn finds_only_a_real_bundle() {
        let app = Path::new("/Applications/Cherry Test.app");
        assert_eq!(
            mac_bundle(&app.join("Contents/MacOS/cherry-test")).as_deref(),
            Some(app)
        );
        assert_eq!(mac_bundle(Path::new("/Users/test/bin/cherry-test")), None);
        assert_eq!(
            mac_bundle(Path::new("/tmp/folder/Contents/MacOS/cherry-test")),
            None
        );
    }

    #[test]
    fn knows_when_it_was_never_installed() {
        for (program, expected) in [
            (
                "/Volumes/Cherry Test/Cherry Test.app/Contents/MacOS/x",
                true,
            ),
            (
                "/private/var/folders/a/AppTranslocation/B/d/Cherry Test.app/Contents/MacOS/x",
                true,
            ),
            ("/Applications/Cherry Test.app/Contents/MacOS/x", false),
        ] {
            assert_eq!(mac_not_installed(Path::new(program)), expected, "{program}");
        }
    }

    #[test]
    fn clears_only_its_own_installers() {
        let temporary = tempfile::tempdir().unwrap();
        for name in [
            "Cherry Test-0.1.1-updater-a1B2c3",
            "Cherry Meter-1.0.1-updater-a1B2c3",
            "Cherry Test-notes",
        ] {
            fs::create_dir(temporary.path().join(name)).unwrap();
        }
        assert!(clear_old_installers(temporary.path(), "Cherry Test"));
        let mut left: Vec<_> = fs::read_dir(temporary.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        left.sort();
        assert_eq!(
            left,
            ["Cherry Meter-1.0.1-updater-a1B2c3", "Cherry Test-notes"]
        );
    }
}
