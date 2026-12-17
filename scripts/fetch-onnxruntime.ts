// Fetches the ONNX Runtime shared library the western OCR loads at runtime
// (ort `load-dynamic`; it is never linked, see western_ocr/mod.rs).
//
// Source: Microsoft's official NuGet package, pinned by SHA-256 for the
// package and for every extracted file. The DLLs land in
// crates/koharu/resources/onnxruntime/ (gitignored), are bundled beside the
// executable by tauri.windows.conf.json (NSIS and MSI), and are copied into
// target/debug and target/release so `bun dev` and the loose release
// executable find them too.
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { unzipSync } from 'fflate'

const VERSION = '1.22.0'
const PACKAGE_URL = `https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime/${VERSION}/microsoft.ml.onnxruntime.${VERSION}.nupkg`
const PACKAGE_SHA256 = 'd571e63a2329baacb713f441e65ad75284de354db6e1ac435fe4bebbb417986a'

// member in the .nupkg -> [file name beside the executable, sha256]
const FILES: Record<string, [string, string]> = {
  'runtimes/win-x64/native/onnxruntime.dll': [
    'onnxruntime.dll',
    '579b636403983254346a5c1d80bd28f1519cd1e284cd204f8d4ff41f8d711559',
  ],
  'runtimes/win-x64/native/onnxruntime_providers_shared.dll': [
    'onnxruntime_providers_shared.dll',
    'ba00ea1ef846c9b909c7854bc56c51051a20f9773b3e1153dda118d4b85d0b93',
  ],
  LICENSE: [
    'LICENSE-ONNXRuntime.txt',
    'c250d6278f0b47a6439fb7592b08b58a55eb9f535aa49a1db63211c3f982b674',
  ],
  'ThirdPartyNotices.txt': [
    'ThirdPartyNotices-ONNXRuntime.txt',
    'e00f828e0a33de591a355ae6606d2625f5758da7d2c844db7821c9dd3e3647b6',
  ],
}

const root = path.resolve(import.meta.dir, '..')
const dest = path.join(root, 'crates', 'koharu', 'resources', 'onnxruntime')

function sha256(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

function check(name: string, data: Uint8Array, expected: string) {
  const actual = sha256(data)
  if (actual !== expected) {
    throw new Error(`${name}: sha256 ${actual} does not match pinned ${expected}`)
  }
}

if (process.platform !== 'win32' && !process.env.ORT_FETCH_FORCE) {
  console.log('onnxruntime: not Windows, skipping DLL fetch')
  process.exit(0)
}

const upToDate = Object.values(FILES).every(([name, hash]) => {
  const file = path.join(dest, name)
  return existsSync(file) && sha256(readFileSync(file)) === hash
})

if (!upToDate) {
  console.log(`onnxruntime: downloading ${VERSION} from NuGet`)
  const response = await fetch(PACKAGE_URL)
  if (!response.ok) {
    throw new Error(`download failed: ${response.status} ${response.statusText}`)
  }
  const pkg = new Uint8Array(await response.arrayBuffer())
  check('Microsoft.ML.OnnxRuntime.nupkg', pkg, PACKAGE_SHA256)
  const entries = unzipSync(pkg, {
    filter: (entry) => entry.name in FILES,
  })
  mkdirSync(dest, { recursive: true })
  for (const [member, [name, hash]] of Object.entries(FILES)) {
    const data = entries[member]
    if (!data) throw new Error(`${member} missing from the NuGet package`)
    check(member, data, hash)
    writeFileSync(path.join(dest, name), data)
  }
  console.log(`onnxruntime: ${VERSION} verified and extracted to ${dest}`)
}

// Beside the loose executables too (dev and release), creating the folders
// ahead of cargo so a clean build already finds the DLLs on first run.
for (const profile of ['debug', 'release']) {
  const folder = path.join(root, 'target', profile)
  mkdirSync(folder, { recursive: true })
  for (const [name] of Object.values(FILES)) {
    copyFileSync(path.join(dest, name), path.join(folder, name))
  }
}
