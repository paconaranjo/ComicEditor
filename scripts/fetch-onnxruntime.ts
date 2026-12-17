// Fetches the ONNX Runtime shared library the western OCR and restoration
// load at runtime (ort `load-dynamic`; it is never linked, see
// western_ocr/mod.rs).
//
// Source: Microsoft's official NuGet packages, pinned by SHA-256 for each
// package and every extracted file. The DirectML build of ONNX Runtime
// (CPU and DirectML providers in one DLL) plus the DirectML redistributable
// let restoration run on any DirectX 12 GPU, falling back to CPU in code
// when no GPU registers; no CUDA or cuDNN install is needed. The DLLs land
// in crates/koharu/resources/onnxruntime/ (gitignored), are bundled beside
// the executable by tauri.windows.conf.json (NSIS and MSI), and are copied
// into target/debug and target/release so `bun dev` and the loose release
// executable find them too.
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { unzipSync } from 'fflate'

const VERSION = '1.22.0'
const DIRECTML_VERSION = '1.15.4'

// package -> { url, sha256, files: member in the .nupkg -> [name beside the
// executable, sha256] }. The DirectML redistributable package is large
// (every platform and the debug symbols); it downloads once and the hashes
// below keep later runs from fetching it again.
const PACKAGES = [
  {
    name: 'Microsoft.ML.OnnxRuntime.DirectML',
    url: `https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime.directml/${VERSION}/microsoft.ml.onnxruntime.directml.${VERSION}.nupkg`,
    sha256: '29f9872d786236b79aa83f94482f3a17c14297e4833768d6d0ed4883ee732e60',
    files: {
      'runtimes/win-x64/native/onnxruntime.dll': [
        'onnxruntime.dll',
        '95366724919f4e95ecc60010912ed538ad9804b6683fbd0aad389749102834b9',
      ],
      'runtimes/win-x64/native/onnxruntime_providers_shared.dll': [
        'onnxruntime_providers_shared.dll',
        'dea79756b1ef0deb317115aa5da45eca8946eafcf1be2dbd9fa3b309551faae5',
      ],
      LICENSE: [
        'LICENSE-ONNXRuntime.txt',
        'c250d6278f0b47a6439fb7592b08b58a55eb9f535aa49a1db63211c3f982b674',
      ],
      'ThirdPartyNotices.txt': [
        'ThirdPartyNotices-ONNXRuntime.txt',
        'e00f828e0a33de591a355ae6606d2625f5758da7d2c844db7821c9dd3e3647b6',
      ],
    },
  },
  {
    name: 'Microsoft.AI.DirectML',
    url: `https://api.nuget.org/v3-flatcontainer/microsoft.ai.directml/${DIRECTML_VERSION}/microsoft.ai.directml.${DIRECTML_VERSION}.nupkg`,
    sha256: '4e7cb7ddce8cf837a7a75dc029209b520ca0101470fcdf275c1f49736a3615b9',
    files: {
      'bin/x64-win/DirectML.dll': [
        'DirectML.dll',
        '9c9e6d822561c6c41b90e6994b3e8857cf1d66dbfb1e0c4c799c7c89b4e92da1',
      ],
      'LICENSE.txt': [
        'LICENSE-DirectML.txt',
        'a05138e3a085ff60a44881eedfa58dccb03ecc1d7b1f6ae888418e8c2fec4b8d',
      ],
      'ThirdPartyNotices.txt': [
        'ThirdPartyNotices-DirectML.txt',
        '2c95795c13ff48a58b6ed916f37901c23d964b5d9d601af422f17ad2172e7950',
      ],
    },
  },
] as const

const FILES = Object.assign({}, ...PACKAGES.map((pkg) => pkg.files))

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
  mkdirSync(dest, { recursive: true })
  for (const pkg of PACKAGES) {
    console.log(`onnxruntime: downloading ${pkg.name} from NuGet`)
    const response = await fetch(pkg.url)
    if (!response.ok) {
      throw new Error(`download failed: ${response.status} ${response.statusText}`)
    }
    const bytes = new Uint8Array(await response.arrayBuffer())
    check(`${pkg.name}.nupkg`, bytes, pkg.sha256)
    const entries = unzipSync(bytes, {
      filter: (entry) => entry.name in pkg.files,
    })
    for (const [member, [name, hash]] of Object.entries(pkg.files)) {
      const data = entries[member]
      if (!data) throw new Error(`${member} missing from ${pkg.name}`)
      check(member, data, hash)
      writeFileSync(path.join(dest, name), data)
    }
  }
  console.log(`onnxruntime: ${VERSION} (DirectML) verified and extracted to ${dest}`)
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
