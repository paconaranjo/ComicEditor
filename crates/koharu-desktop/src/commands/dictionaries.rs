//! The full spelling dictionaries behind the OCR review and the spelling
//! pass. They are not bundled: each language's Hunspell dictionary is
//! downloaded from the LibreOffice dictionaries repository at a pinned
//! commit the first time spelling is used, verified by SHA-256 before it
//! is kept, and read from ComicEditor's own folder after that, so later
//! reviews work offline. Each dictionary keeps its own license (English:
//! the SCOWL permissive notices; Spanish: GPL-3.0-or-later,
//! LGPL-3.0-or-later, or MPL-1.1-or-later; French: MPL-2.0), credited in
//! the README; the files are data read as text, never executed.

use std::{
    path::{Path, PathBuf},
    time::Duration,
};

use anyhow::{Context as _, ensure};
use serde::Serialize;
use sha2::{Digest as _, Sha256};
use specta::Type;

use super::Result;

/// The LibreOffice dictionaries commit every file below is pinned to.
/// Updating a dictionary means updating this commit and every hash in the
/// same change, after re-checking each dictionary's license.
const COMMIT: &str = "79195b017e6d70151337856c59e7d13d311d6630";

/// No dictionary file is anywhere near this; a larger answer is not the
/// pinned file, whatever its hash would say.
const MAX_BYTES: usize = 4 * 1024 * 1024;

/// One language's dictionary: where its files live in the pinned commit,
/// the SHA-256 each must match, and the name each is kept under.
struct Pinned {
    dic_path: &'static str,
    dic_sha256: &'static str,
    dic_name: &'static str,
    aff_path: &'static str,
    aff_sha256: &'static str,
    aff_name: &'static str,
}

fn pinned(language: &str) -> Option<Pinned> {
    Some(match language {
        "en" => Pinned {
            dic_path: "en/en_US.dic",
            dic_sha256: "f0b1a234bd178bdd01875b2a392a9647f888b8fe879f79c52aae62c2759b3647",
            dic_name: "en_US.dic",
            aff_path: "en/en_US.aff",
            aff_sha256: "e746c882dd6f303c2c46e7452804b9201115a6942cfeb15f18f8edf774d2e24e",
            aff_name: "en_US.aff",
        },
        "es" => Pinned {
            dic_path: "es/es_ES.dic",
            dic_sha256: "6975dddec3d5d2c676069537bc67b4b5f786c65c5d4cf6703a82acf779ac9ec1",
            dic_name: "es_ES.dic",
            aff_path: "es/es_ES.aff",
            aff_sha256: "e73a9bf8e1383f4986a5dc9e2fbed49371c0c61f511c626d15586bd433c1cad9",
            aff_name: "es_ES.aff",
        },
        "fr" => Pinned {
            dic_path: "fr_FR/dictionaries/fr.dic",
            dic_sha256: "b78a868e31dd6e373b6c3217969afb898a9acde828a5e7ef97308da42218c88c",
            dic_name: "fr_FR.dic",
            aff_path: "fr_FR/dictionaries/fr.aff",
            aff_sha256: "c176610cd5dc4846806a65ddd029f422d87978bf58f224aa44222662a16a2de5",
            aff_name: "fr_FR.aff",
        },
        _ => return None,
    })
}

/// A language's Hunspell dictionary as text: the word list and the affix
/// rules that derive its forms.
#[derive(Serialize, Type)]
pub struct Dictionary {
    pub dic: String,
    pub aff: String,
}

/// `language`'s dictionary (`en`, `es`, or `fr`), downloaded and verified
/// on first use and read from the dictionaries folder after that.
#[tauri::command]
#[specta::specta]
pub async fn get_dictionary(language: String) -> Result<Dictionary> {
    let Some(pinned) = pinned(&language) else {
        return Err(anyhow::anyhow!("no dictionary for {language}").into());
    };
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("ComicEditor")
        .build()?;
    let folder = folder();
    let dic = fetch(
        &client,
        &folder,
        pinned.dic_path,
        pinned.dic_sha256,
        pinned.dic_name,
    )
    .await?;
    let aff = fetch(
        &client,
        &folder,
        pinned.aff_path,
        pinned.aff_sha256,
        pinned.aff_name,
    )
    .await?;
    Ok(Dictionary {
        dic: String::from_utf8(dic).context("the dictionary word list is not UTF-8")?,
        aff: String::from_utf8(aff).context("the dictionary affix rules are not UTF-8")?,
    })
}

/// The spelling languages, in the order Options → Models lists them.
const LANGUAGES: [&str; 3] = ["en", "es", "fr"];

/// The downloaded dictionaries as installed packages for Options →
/// Models, under the id `dictionary/<language>`. A dictionary counts
/// only when both of its files are kept; a lone file is a download the
/// spelling pass has not finished, and it fetches the pair again on use.
pub(crate) fn installed() -> Vec<koharu_runtime::InstalledModel> {
    installed_in(&folder())
}

fn installed_in(folder: &Path) -> Vec<koharu_runtime::InstalledModel> {
    LANGUAGES
        .iter()
        .filter_map(|language| {
            let pinned = pinned(language)?;
            let dic = std::fs::metadata(folder.join(pinned.dic_name)).ok()?;
            let aff = std::fs::metadata(folder.join(pinned.aff_name)).ok()?;
            Some(koharu_runtime::InstalledModel {
                id: format!("dictionary/{language}"),
                name: format!(
                    "LibreOffice/dictionaries/{}",
                    pinned.dic_name.trim_end_matches(".dic")
                ),
                size_bytes: dic.len() + aff.len(),
            })
        })
        .collect()
}

/// Deletes `language`'s downloaded dictionary files; a file that is
/// already gone is not an error. The dictionary downloads again the
/// next time spelling uses it.
pub(crate) fn uninstall(language: &str) -> anyhow::Result<()> {
    uninstall_in(&folder(), language)
}

fn uninstall_in(folder: &Path, language: &str) -> anyhow::Result<()> {
    let pinned = pinned(language).ok_or_else(|| anyhow::anyhow!("no dictionary for {language}"))?;
    for name in [pinned.dic_name, pinned.aff_name] {
        match std::fs::remove_file(folder.join(name)) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }
    Ok(())
}

/// ComicEditor's `dictionaries` folder: beside the store in the folder
/// chosen in Options or the portable root, else in the OS cache folder's
/// `ComicEditor`, where the store and the imported fonts live too.
fn folder() -> PathBuf {
    if let Some(chosen) = koharu_config::get::<koharu_config::StorageConfig>()
        .ok()
        .and_then(|storage| storage.folder())
    {
        return chosen.join("dictionaries");
    }
    if let Some(root) = koharu_runtime::root() {
        return root.join("dictionaries");
    }
    dirs::cache_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("ComicEditor")
        .join("dictionaries")
}

/// The pinned file at `path`, from the folder when the copy there already
/// matches `sha256`, else downloaded, verified, and only then kept. A
/// copy that no longer matches is replaced, never read.
async fn fetch(
    client: &reqwest::Client,
    folder: &Path,
    path: &str,
    sha256: &str,
    name: &str,
) -> anyhow::Result<Vec<u8>> {
    let kept = folder.join(name);
    if let Ok(bytes) = std::fs::read(&kept)
        && verify(&bytes, sha256).is_ok()
    {
        return Ok(bytes);
    }
    let url = format!("https://raw.githubusercontent.com/LibreOffice/dictionaries/{COMMIT}/{path}");
    let response = client
        .get(&url)
        .send()
        .await
        .with_context(|| format!("downloading the dictionary file {path}"))?
        .error_for_status()
        .with_context(|| format!("downloading the dictionary file {path}"))?;
    ensure!(
        response
            .content_length()
            .is_none_or(|length| length <= MAX_BYTES as u64),
        "the dictionary file {path} is larger than any dictionary"
    );
    let bytes = response.bytes().await?.to_vec();
    ensure!(
        bytes.len() <= MAX_BYTES,
        "the dictionary file {path} is larger than any dictionary"
    );
    verify(&bytes, sha256)
        .with_context(|| format!("the dictionary file {path} doesn't match its pinned SHA-256"))?;
    std::fs::create_dir_all(folder)?;
    let staging = folder.join(format!("{name}.part"));
    std::fs::write(&staging, &bytes)?;
    std::fs::rename(&staging, &kept)?;
    Ok(bytes)
}

/// Whether `bytes` is the file `sha256` pins.
fn verify(bytes: &[u8], sha256: &str) -> anyhow::Result<()> {
    ensure!(
        format!("{:x}", Sha256::digest(bytes)) == sha256,
        "SHA-256 mismatch"
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verifies_the_pinned_sha256() {
        // SHA-256 of "abc", the FIPS 180-4 example.
        let pinned = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert!(verify(b"abc", pinned).is_ok());
        assert!(verify(b"abd", pinned).is_err());
    }

    fn scratch() -> PathBuf {
        let folder = std::env::temp_dir().join(format!(
            "comiceditor-dictionaries-test-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&folder).unwrap();
        folder
    }

    #[test]
    fn installed_lists_only_complete_dictionaries() {
        let folder = scratch();
        assert!(installed_in(&folder).is_empty());

        std::fs::write(folder.join("en_US.dic"), b"abc").unwrap();
        std::fs::write(folder.join("en_US.aff"), b"de").unwrap();
        // A word list without its affix rules is not a kept dictionary.
        std::fs::write(folder.join("es_ES.dic"), b"hola").unwrap();

        let installed = installed_in(&folder);
        assert_eq!(installed.len(), 1);
        assert_eq!(installed[0].id, "dictionary/en");
        assert_eq!(installed[0].name, "LibreOffice/dictionaries/en_US");
        assert_eq!(installed[0].size_bytes, 5);

        std::fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn uninstall_removes_both_files() {
        let folder = scratch();
        std::fs::write(folder.join("fr_FR.dic"), b"mot").unwrap();
        std::fs::write(folder.join("fr_FR.aff"), b"r").unwrap();

        uninstall_in(&folder, "fr").unwrap();
        assert!(!folder.join("fr_FR.dic").exists());
        assert!(!folder.join("fr_FR.aff").exists());
        assert!(installed_in(&folder).is_empty());

        // Already gone is fine; an unknown language is not.
        uninstall_in(&folder, "fr").unwrap();
        assert!(uninstall_in(&folder, "de").is_err());

        std::fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn every_language_pins_both_files() {
        for language in ["en", "es", "fr"] {
            let pinned = pinned(language).unwrap();
            for hash in [pinned.dic_sha256, pinned.aff_sha256] {
                assert_eq!(hash.len(), 64);
                assert!(hash.bytes().all(|byte| byte.is_ascii_hexdigit()));
            }
        }
        assert!(pinned("de").is_none());
    }
}
