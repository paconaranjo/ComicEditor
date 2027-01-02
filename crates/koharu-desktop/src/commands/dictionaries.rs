//! The full spelling dictionaries behind the OCR review and the spelling
//! pass. They are not bundled: each language's Hunspell dictionary is
//! downloaded at a pinned commit the first time spelling is used, verified
//! by SHA-256 before it is kept, and read from ComicEditor's own folder
//! after that, so later reviews work offline.
//!
//! A language with more than one dictionary offers its variants in
//! Options → Resources: Spanish by country plus the RLA-ES authors'
//! region-free `es_ANY`, and English by country; French has a single
//! dictionary, so it has no variant to choose. The chosen variant is the
//! one spelling uses, the one listed as installed, and the one uninstall
//! removes; switching downloads the new variant and drops the old one's
//! files, so a language never keeps two. Each dictionary keeps its own
//! license (English: the SCOWL permissive notices; Spanish, from
//! LibreOffice or from RLA-ES alike: GPL-3.0-or-later,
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

/// The LibreOffice dictionaries commit the LibreOffice files below are
/// pinned to. Updating a dictionary means updating this commit and every
/// hash in the same change, after re-checking each dictionary's license.
const COMMIT: &str = "79195b017e6d70151337856c59e7d13d311d6630";

/// The RLA-ES commit the region-free Spanish dictionary is pinned to:
/// the same authors as LibreOffice's Spanish dictionaries, whose
/// repository keeps the `es_ANY` build LibreOffice does not carry.
const RLA_COMMIT: &str = "cf67981ae1b2b9c4dfdb20affbf6d3d6bbae0b1d";

/// No dictionary file is anywhere near this; a larger answer is not the
/// pinned file, whatever its hash would say.
const MAX_BYTES: usize = 4 * 1024 * 1024;

/// Where a variant's files are downloaded from.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Source {
    LibreOffice,
    RlaEs,
}

impl Source {
    /// The credit the installed list names the dictionary under.
    fn credit(self) -> &'static str {
        match self {
            Source::LibreOffice => "LibreOffice/dictionaries",
            Source::RlaEs => "RLA-ES",
        }
    }

    fn url(self, path: &str) -> String {
        match self {
            Source::LibreOffice => format!(
                "https://raw.githubusercontent.com/LibreOffice/dictionaries/{COMMIT}/{path}"
            ),
            Source::RlaEs => {
                format!("https://raw.githubusercontent.com/sbosio/rla-es/{RLA_COMMIT}/{path}")
            }
        }
    }
}

/// One variant of a language's dictionary: where its files live in its
/// pinned commit, the SHA-256 each must match, and the name each is kept
/// under. The first variant of a language is the one spelling uses until
/// another is chosen in Options → Resources.
struct Variant {
    id: &'static str,
    source: Source,
    dic_path: &'static str,
    dic_sha256: &'static str,
    dic_name: &'static str,
    aff_path: &'static str,
    aff_sha256: &'static str,
    aff_name: &'static str,
}

/// `language`'s variants, the default first; empty for a language with
/// no dictionary.
fn variants(language: &str) -> &'static [Variant] {
    match language {
        "en" => EN,
        "es" => ES,
        "fr" => FR,
        _ => &[],
    }
}

/// The variant spelling uses for `language`: the chosen one, or the
/// default when `id` names none of them.
fn variant(language: &str, id: Option<&str>) -> Option<&'static Variant> {
    let all = variants(language);
    id.and_then(|id| all.iter().find(|variant| variant.id == id))
        .or_else(|| all.first())
}

const EN: &[Variant] = &[
    Variant {
        id: "US",
        source: Source::LibreOffice,
        dic_path: "en/en_US.dic",
        dic_sha256: "f0b1a234bd178bdd01875b2a392a9647f888b8fe879f79c52aae62c2759b3647",
        dic_name: "en_US.dic",
        aff_path: "en/en_US.aff",
        aff_sha256: "e746c882dd6f303c2c46e7452804b9201115a6942cfeb15f18f8edf774d2e24e",
        aff_name: "en_US.aff",
    },
    Variant {
        id: "GB",
        source: Source::LibreOffice,
        dic_path: "en/en_GB.dic",
        dic_sha256: "04e90f34f5263bf26780e9c4a442e9ad16584e227af49ddd1b3b21b01df5b29c",
        dic_name: "en_GB.dic",
        aff_path: "en/en_GB.aff",
        aff_sha256: "0fd6ed120ef28957847d98ba5149b117e27116cf81b5aa36208453f6755a36fd",
        aff_name: "en_GB.aff",
    },
    Variant {
        id: "CA",
        source: Source::LibreOffice,
        dic_path: "en/en_CA.dic",
        dic_sha256: "53096689870246a78fa408b1e7a8c49bc140bd466a84a384cfb509445fff7173",
        dic_name: "en_CA.dic",
        aff_path: "en/en_CA.aff",
        aff_sha256: "e746c882dd6f303c2c46e7452804b9201115a6942cfeb15f18f8edf774d2e24e",
        aff_name: "en_CA.aff",
    },
    Variant {
        id: "AU",
        source: Source::LibreOffice,
        dic_path: "en/en_AU.dic",
        dic_sha256: "aa07c46571f306b79fc1bc534357ed357af15687381b26f891ba66e8a2caed89",
        dic_name: "en_AU.dic",
        aff_path: "en/en_AU.aff",
        aff_sha256: "e746c882dd6f303c2c46e7452804b9201115a6942cfeb15f18f8edf774d2e24e",
        aff_name: "en_AU.aff",
    },
    Variant {
        id: "ZA",
        source: Source::LibreOffice,
        dic_path: "en/en_ZA.dic",
        dic_sha256: "a438af6c6bfa9b25208d72c6ebf53507e178d6e6d285895e97870c36193433b1",
        dic_name: "en_ZA.dic",
        aff_path: "en/en_ZA.aff",
        aff_sha256: "5ddaf2bd123df16cbb887adf7dd835593200d0454703c461714886833c9ddec9",
        aff_name: "en_ZA.aff",
    },
];

const ES: &[Variant] = &[
    Variant {
        id: "ES",
        source: Source::LibreOffice,
        dic_path: "es/es_ES.dic",
        dic_sha256: "6975dddec3d5d2c676069537bc67b4b5f786c65c5d4cf6703a82acf779ac9ec1",
        dic_name: "es_ES.dic",
        aff_path: "es/es_ES.aff",
        aff_sha256: "e73a9bf8e1383f4986a5dc9e2fbed49371c0c61f511c626d15586bd433c1cad9",
        aff_name: "es_ES.aff",
    },
    Variant {
        id: "MX",
        source: Source::LibreOffice,
        dic_path: "es/es_MX.dic",
        dic_sha256: "44ce35af220962c68f97962776639bef271f7d90a85ba924b539a36e33315f82",
        dic_name: "es_MX.dic",
        aff_path: "es/es_MX.aff",
        aff_sha256: "d966cb748e4a688ed75ec84b50c0835ac438e5325ee4fce703a093794f9cba7e",
        aff_name: "es_MX.aff",
    },
    Variant {
        id: "AR",
        source: Source::LibreOffice,
        dic_path: "es/es_AR.dic",
        dic_sha256: "4fe3e193425bb3841ee218d36a9fc95d85b8daa8909363bdbba55a2f9f4e3d1d",
        dic_name: "es_AR.dic",
        aff_path: "es/es_AR.aff",
        aff_sha256: "e9a96514295f8664db270d024c345700ccb9410a384eb71aec0fe5f0931d8c70",
        aff_name: "es_AR.aff",
    },
    Variant {
        id: "BO",
        source: Source::LibreOffice,
        dic_path: "es/es_BO.dic",
        dic_sha256: "c882b993a0ae83c94ab94c4b84a8f8300979e0e44fc4dceb2f15eaba521a30e7",
        dic_name: "es_BO.dic",
        aff_path: "es/es_BO.aff",
        aff_sha256: "dc8213bb8fb08e51dd5869b348d873de23f89e3315656396ca3031fe1d7ffcea",
        aff_name: "es_BO.aff",
    },
    Variant {
        id: "CL",
        source: Source::LibreOffice,
        dic_path: "es/es_CL.dic",
        dic_sha256: "e249a50ed9c9b939801bd2ba12099c9decb59217782c59fc65e7f72831b0b401",
        dic_name: "es_CL.dic",
        aff_path: "es/es_CL.aff",
        aff_sha256: "dc8213bb8fb08e51dd5869b348d873de23f89e3315656396ca3031fe1d7ffcea",
        aff_name: "es_CL.aff",
    },
    Variant {
        id: "CO",
        source: Source::LibreOffice,
        dic_path: "es/es_CO.dic",
        dic_sha256: "10f5e38e1c6898194cd860c237b1569725f721eb5eb0705e3a7158c69652c226",
        dic_name: "es_CO.dic",
        aff_path: "es/es_CO.aff",
        aff_sha256: "243d5dc50b68261dd10118799724beb95a6c19d4f9d6848ebfc977430bf2f8e2",
        aff_name: "es_CO.aff",
    },
    Variant {
        id: "CR",
        source: Source::LibreOffice,
        dic_path: "es/es_CR.dic",
        dic_sha256: "073b27663394a297eb1c896419b5b5518bd5b345acfe244d00968433ad9709bd",
        dic_name: "es_CR.dic",
        aff_path: "es/es_CR.aff",
        aff_sha256: "dc8213bb8fb08e51dd5869b348d873de23f89e3315656396ca3031fe1d7ffcea",
        aff_name: "es_CR.aff",
    },
    Variant {
        id: "CU",
        source: Source::LibreOffice,
        dic_path: "es/es_CU.dic",
        dic_sha256: "3fc1bb0eeffdb99ec8851166453b8d32745da51e9d1036c689f2512dd22c887c",
        dic_name: "es_CU.dic",
        aff_path: "es/es_CU.aff",
        aff_sha256: "dc8213bb8fb08e51dd5869b348d873de23f89e3315656396ca3031fe1d7ffcea",
        aff_name: "es_CU.aff",
    },
    Variant {
        id: "DO",
        source: Source::LibreOffice,
        dic_path: "es/es_DO.dic",
        dic_sha256: "194293e1785b2a0ce9b8166cdc4164afebc1ef57db92305786b32350fcb13832",
        dic_name: "es_DO.dic",
        aff_path: "es/es_DO.aff",
        aff_sha256: "dc8213bb8fb08e51dd5869b348d873de23f89e3315656396ca3031fe1d7ffcea",
        aff_name: "es_DO.aff",
    },
    Variant {
        id: "EC",
        source: Source::LibreOffice,
        dic_path: "es/es_EC.dic",
        dic_sha256: "caeea1b6bb09c80ca1ff36c81a02ca868fe709f330ac4303806cbf1cd7a6bc0b",
        dic_name: "es_EC.dic",
        aff_path: "es/es_EC.aff",
        aff_sha256: "dc8213bb8fb08e51dd5869b348d873de23f89e3315656396ca3031fe1d7ffcea",
        aff_name: "es_EC.aff",
    },
    Variant {
        id: "GQ",
        source: Source::LibreOffice,
        dic_path: "es/es_GQ.dic",
        dic_sha256: "967175eb16b2cccd8f1ed327098c279848840fff6fe0f729fcf614ec77c54380",
        dic_name: "es_GQ.dic",
        aff_path: "es/es_GQ.aff",
        aff_sha256: "674c5a4b4d39fd3b4452f045a4e6e0649db4a2ce23f5903df8c311e21f1a757c",
        aff_name: "es_GQ.aff",
    },
    Variant {
        id: "GT",
        source: Source::LibreOffice,
        dic_path: "es/es_GT.dic",
        dic_sha256: "f424e3546db88d36b38bbc735fd01126296a4f7500ca1368d7017fac561107e7",
        dic_name: "es_GT.dic",
        aff_path: "es/es_GT.aff",
        aff_sha256: "2cdfcb8d86b70090b3f23f2fe2b6d9d6cfa5f76c803fa8229c674af2b87e6adc",
        aff_name: "es_GT.aff",
    },
    Variant {
        id: "HN",
        source: Source::LibreOffice,
        dic_path: "es/es_HN.dic",
        dic_sha256: "a1fa7c74a68cb4e7746bae221dd53a27467c320a1cdc2d712cf55926896ee28d",
        dic_name: "es_HN.dic",
        aff_path: "es/es_HN.aff",
        aff_sha256: "dc8213bb8fb08e51dd5869b348d873de23f89e3315656396ca3031fe1d7ffcea",
        aff_name: "es_HN.aff",
    },
    Variant {
        id: "NI",
        source: Source::LibreOffice,
        dic_path: "es/es_NI.dic",
        dic_sha256: "4d7ecc54d369aab904733e64729fffa42413412e14e6a27a32f7fbd56e9161b9",
        dic_name: "es_NI.dic",
        aff_path: "es/es_NI.aff",
        aff_sha256: "dc8213bb8fb08e51dd5869b348d873de23f89e3315656396ca3031fe1d7ffcea",
        aff_name: "es_NI.aff",
    },
    Variant {
        id: "PA",
        source: Source::LibreOffice,
        dic_path: "es/es_PA.dic",
        dic_sha256: "bd87e7e25b776d8fe96c4197360909b41d45289ec91c7c47eb000948c04a3ae2",
        dic_name: "es_PA.dic",
        aff_path: "es/es_PA.aff",
        aff_sha256: "dc8213bb8fb08e51dd5869b348d873de23f89e3315656396ca3031fe1d7ffcea",
        aff_name: "es_PA.aff",
    },
    Variant {
        id: "PE",
        source: Source::LibreOffice,
        dic_path: "es/es_PE.dic",
        dic_sha256: "1d810a0a319fee329000538cf4df76621bb71228172558b87490f8b9c19b9d75",
        dic_name: "es_PE.dic",
        aff_path: "es/es_PE.aff",
        aff_sha256: "d966cb748e4a688ed75ec84b50c0835ac438e5325ee4fce703a093794f9cba7e",
        aff_name: "es_PE.aff",
    },
    Variant {
        id: "PH",
        source: Source::LibreOffice,
        dic_path: "es/es_PH.dic",
        dic_sha256: "ce05ef779b88e398b9949cb873ee3cf0827685884116d48250d157f50faeb9b3",
        dic_name: "es_PH.dic",
        aff_path: "es/es_PH.aff",
        aff_sha256: "674c5a4b4d39fd3b4452f045a4e6e0649db4a2ce23f5903df8c311e21f1a757c",
        aff_name: "es_PH.aff",
    },
    Variant {
        id: "PR",
        source: Source::LibreOffice,
        dic_path: "es/es_PR.dic",
        dic_sha256: "11e0815f41a25aac5d6871a13767b1c14a1c6ad5a7c40b359fc4c22f8297ff7f",
        dic_name: "es_PR.dic",
        aff_path: "es/es_PR.aff",
        aff_sha256: "dc8213bb8fb08e51dd5869b348d873de23f89e3315656396ca3031fe1d7ffcea",
        aff_name: "es_PR.aff",
    },
    Variant {
        id: "PY",
        source: Source::LibreOffice,
        dic_path: "es/es_PY.dic",
        dic_sha256: "f9a18929f9e5234bc4aba83df1744351156932cb47b77b2ed3358c3170bb41ff",
        dic_name: "es_PY.dic",
        aff_path: "es/es_PY.aff",
        aff_sha256: "dc8213bb8fb08e51dd5869b348d873de23f89e3315656396ca3031fe1d7ffcea",
        aff_name: "es_PY.aff",
    },
    Variant {
        id: "SV",
        source: Source::LibreOffice,
        dic_path: "es/es_SV.dic",
        dic_sha256: "3a015f4469046d37806bf374c4d88149cdf570f467a60732f50d736f23d9cac5",
        dic_name: "es_SV.dic",
        aff_path: "es/es_SV.aff",
        aff_sha256: "dc8213bb8fb08e51dd5869b348d873de23f89e3315656396ca3031fe1d7ffcea",
        aff_name: "es_SV.aff",
    },
    Variant {
        id: "US",
        source: Source::LibreOffice,
        dic_path: "es/es_US.dic",
        dic_sha256: "d46932a5c0ec3881fdf265333df4de45a73de51741baedcb5bb54d37b03979c8",
        dic_name: "es_US.dic",
        aff_path: "es/es_US.aff",
        aff_sha256: "674c5a4b4d39fd3b4452f045a4e6e0649db4a2ce23f5903df8c311e21f1a757c",
        aff_name: "es_US.aff",
    },
    Variant {
        id: "UY",
        source: Source::LibreOffice,
        dic_path: "es/es_UY.dic",
        dic_sha256: "9f05b75265a78bcd394993b7fee5f9f0e4031c41ce8915828c6fce8ee6579e13",
        dic_name: "es_UY.dic",
        aff_path: "es/es_UY.aff",
        aff_sha256: "d7ace3a7ef1fdf6dc89701d37f109730c0bc19aeaeda0ecf59fc67a1c5c28232",
        aff_name: "es_UY.aff",
    },
    Variant {
        id: "VE",
        source: Source::LibreOffice,
        dic_path: "es/es_VE.dic",
        dic_sha256: "57eb3aa695c24e1f8f469ac86367b952194c08ee25bc2b761ba4681686ccc723",
        dic_name: "es_VE.dic",
        aff_path: "es/es_VE.aff",
        aff_sha256: "d966cb748e4a688ed75ec84b50c0835ac438e5325ee4fce703a093794f9cba7e",
        aff_name: "es_VE.aff",
    },
    Variant {
        id: "ANY",
        source: Source::RlaEs,
        dic_path: "source-code/hispalabras-0.1/hispalabras/es_ANY.dic",
        dic_sha256: "c5e1234160cc0355540437e463a8ec40af46b412290ae00f1f4512d32c8517f7",
        dic_name: "es_ANY.dic",
        aff_path: "source-code/hispalabras-0.1/hispalabras/es_ANY.aff",
        aff_sha256: "7a7858a43f8d608bd79b69b47a32f7c995a0afac61355c9ea6db0bdc949142fc",
        aff_name: "es_ANY.aff",
    },
];

const FR: &[Variant] = &[Variant {
    id: "FR",
    source: Source::LibreOffice,
    dic_path: "fr_FR/dictionaries/fr.dic",
    dic_sha256: "b78a868e31dd6e373b6c3217969afb898a9acde828a5e7ef97308da42218c88c",
    dic_name: "fr_FR.dic",
    aff_path: "fr_FR/dictionaries/fr.aff",
    aff_sha256: "c176610cd5dc4846806a65ddd029f422d87978bf58f224aa44222662a16a2de5",
    aff_name: "fr_FR.aff",
}];

/// A language's Hunspell dictionary as text: the word list and the affix
/// rules that derive its forms.
#[derive(Serialize, Type)]
pub struct Dictionary {
    pub dic: String,
    pub aff: String,
}

/// `language`'s dictionary in the chosen `variant` (its id, as
/// `list_dictionary_variants` lists them; the default variant when none
/// is named), downloaded and verified on first use and read from the
/// dictionaries folder after that. Keeping the chosen variant drops the
/// language's other variants from the folder, so the installed list and
/// uninstall always speak of the one spelling uses.
#[tauri::command]
#[specta::specta]
pub async fn get_dictionary(language: String, variant: Option<String>) -> Result<Dictionary> {
    let Some(chosen) = self::variant(&language, variant.as_deref()) else {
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
        chosen.source.url(chosen.dic_path),
        chosen.dic_sha256,
        chosen.dic_name,
    )
    .await?;
    let aff = fetch(
        &client,
        &folder,
        chosen.source.url(chosen.aff_path),
        chosen.aff_sha256,
        chosen.aff_name,
    )
    .await?;
    drop_other_variants(&folder, &language, chosen);
    Ok(Dictionary {
        dic: String::from_utf8(dic).context("the dictionary word list is not UTF-8")?,
        aff: String::from_utf8(aff).context("the dictionary affix rules are not UTF-8")?,
    })
}

/// One spelling language and the ids of its dictionary variants, the
/// default first, for the variant choice in Options → Resources.
#[derive(Serialize, Type)]
pub struct DictionaryVariants {
    pub language: String,
    pub variants: Vec<String>,
}

/// Every spelling language's dictionary variants, in the order Options →
/// Resources lists them.
#[tauri::command]
#[specta::specta]
pub fn list_dictionary_variants() -> Vec<DictionaryVariants> {
    LANGUAGES
        .iter()
        .map(|language| DictionaryVariants {
            language: (*language).to_owned(),
            variants: variants(language)
                .iter()
                .map(|variant| variant.id.to_owned())
                .collect(),
        })
        .collect()
}

/// The spelling languages, in the order Options → Resources lists them.
const LANGUAGES: [&str; 3] = ["en", "es", "fr"];

/// The downloaded dictionaries as installed packages for Options →
/// Resources, under the id `dictionary/<language>`. A language counts
/// with the first of its variants whose pair of files is kept; a lone
/// file is a download the spelling pass has not finished, and it fetches
/// the pair again on use.
pub(crate) fn installed() -> Vec<koharu_runtime::InstalledModel> {
    installed_in(&folder())
}

fn installed_in(folder: &Path) -> Vec<koharu_runtime::InstalledModel> {
    LANGUAGES
        .iter()
        .filter_map(|language| {
            let kept = variants(language).iter().find(|variant| {
                folder.join(variant.dic_name).exists() && folder.join(variant.aff_name).exists()
            })?;
            let dic = std::fs::metadata(folder.join(kept.dic_name)).ok()?;
            let aff = std::fs::metadata(folder.join(kept.aff_name)).ok()?;
            Some(koharu_runtime::InstalledModel {
                id: format!("dictionary/{language}"),
                name: format!(
                    "{}/{}",
                    kept.source.credit(),
                    kept.dic_name.trim_end_matches(".dic")
                ),
                size_bytes: dic.len() + aff.len(),
            })
        })
        .collect()
}

/// Deletes `language`'s downloaded dictionary files, whichever variant
/// is kept; a file that is already gone is not an error. The dictionary
/// downloads again the next time spelling uses it.
pub(crate) fn uninstall(language: &str) -> anyhow::Result<()> {
    uninstall_in(&folder(), language)
}

fn uninstall_in(folder: &Path, language: &str) -> anyhow::Result<()> {
    ensure!(
        !variants(language).is_empty(),
        "no dictionary for {language}"
    );
    for variant in variants(language) {
        remove(folder, variant.dic_name)?;
        remove(folder, variant.aff_name)?;
    }
    Ok(())
}

/// Removes `language`'s kept variants other than `kept`, best effort:
/// keeping a second variant would leave the installed list and
/// uninstall speaking of a dictionary spelling no longer uses.
fn drop_other_variants(folder: &Path, language: &str, kept: &Variant) {
    for variant in variants(language) {
        if variant.id != kept.id {
            let _ = remove(folder, variant.dic_name);
            let _ = remove(folder, variant.aff_name);
        }
    }
}

fn remove(folder: &Path, name: &str) -> anyhow::Result<()> {
    match std::fs::remove_file(folder.join(name)) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.into()),
    }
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

/// The pinned file at `url`, from the folder when the copy there already
/// matches `sha256`, else downloaded, verified, and only then kept. A
/// copy that no longer matches is replaced, never read.
async fn fetch(
    client: &reqwest::Client,
    folder: &Path,
    url: String,
    sha256: &str,
    name: &str,
) -> anyhow::Result<Vec<u8>> {
    let kept = folder.join(name);
    if let Ok(bytes) = std::fs::read(&kept)
        && verify(&bytes, sha256).is_ok()
    {
        return Ok(bytes);
    }
    let response = client
        .get(&url)
        .send()
        .await
        .with_context(|| format!("downloading the dictionary file {url}"))?
        .error_for_status()
        .with_context(|| format!("downloading the dictionary file {url}"))?;
    ensure!(
        response
            .content_length()
            .is_none_or(|length| length <= MAX_BYTES as u64),
        "the dictionary file {url} is larger than any dictionary"
    );
    let bytes = response.bytes().await?.to_vec();
    ensure!(
        bytes.len() <= MAX_BYTES,
        "the dictionary file {url} is larger than any dictionary"
    );
    verify(&bytes, sha256)
        .with_context(|| format!("the dictionary file {url} doesn't match its pinned SHA-256"))?;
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
    fn installed_lists_the_kept_variant() {
        let folder = scratch();
        std::fs::write(folder.join("es_MX.dic"), b"hola").unwrap();
        std::fs::write(folder.join("es_MX.aff"), b"r").unwrap();
        std::fs::write(folder.join("es_ANY.dic"), b"hola").unwrap();
        std::fs::write(folder.join("es_ANY.aff"), b"r").unwrap();

        let installed = installed_in(&folder);
        assert_eq!(installed.len(), 1);
        assert_eq!(installed[0].id, "dictionary/es");
        // The first complete pair in variant order is the kept one.
        assert_eq!(installed[0].name, "LibreOffice/dictionaries/es_MX");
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
    fn uninstall_removes_whichever_variant_is_kept() {
        let folder = scratch();
        std::fs::write(folder.join("es_MX.dic"), b"hola").unwrap();
        std::fs::write(folder.join("es_MX.aff"), b"r").unwrap();

        uninstall_in(&folder, "es").unwrap();
        assert!(!folder.join("es_MX.dic").exists());
        assert!(!folder.join("es_MX.aff").exists());

        std::fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn every_variant_pins_both_files() {
        for language in ["en", "es", "fr"] {
            assert!(!variants(language).is_empty());
            for variant in variants(language) {
                for hash in [variant.dic_sha256, variant.aff_sha256] {
                    assert_eq!(hash.len(), 64);
                    assert!(hash.bytes().all(|byte| byte.is_ascii_hexdigit()));
                }
            }
        }
        assert!(variants("de").is_empty());
    }

    #[test]
    fn the_choice_resolves_to_a_variant() {
        // No choice, and a choice that names nothing, both fall back to
        // the default variant; a real choice is honored.
        assert_eq!(variant("en", None).unwrap().id, "US");
        assert_eq!(variant("es", None).unwrap().id, "ES");
        assert_eq!(variant("es", Some("??")).unwrap().id, "ES");
        assert_eq!(variant("es", Some("MX")).unwrap().dic_name, "es_MX.dic");
        assert_eq!(variant("en", Some("GB")).unwrap().dic_name, "en_GB.dic");
        assert!(variant("de", None).is_none());

        // The region-free Spanish dictionary is the RLA-ES one; every
        // other variant comes from LibreOffice.
        let neutral = variant("es", Some("ANY")).unwrap();
        assert_eq!(neutral.source, Source::RlaEs);
        assert_eq!(neutral.dic_name, "es_ANY.dic");
        assert!(
            variants("es")
                .iter()
                .filter(|variant| variant.id != "ANY")
                .all(|variant| variant.source == Source::LibreOffice)
        );
        // French has a single dictionary, so it has no variant to choose.
        assert_eq!(variants("fr").len(), 1);
    }
}
