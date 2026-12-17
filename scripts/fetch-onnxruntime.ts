// Fetches the ONNX Runtime shared library the western OCR and restoration
// load at runtime (ort `load-dynamic`; it is never linked, see
// western_ocr/mod.rs).
//
// Sources: Microsoft's official packages, pinned by SHA-256 for each
// package and every extracted file.
// - Windows: the DirectML build from NuGet (CPU and DirectML providers in
//   one DLL) plus the DirectML redistributable, so restoration runs on
//   any DirectX 12 GPU with no CUDA or cuDNN install.
// - macOS: the official release tarball, whose dylib carries the CoreML
//   provider (GPU and Neural Engine on Apple silicon).
// - Linux: the official release tarball, CPU only for now.
// Everywhere, code falls back to CPU when no GPU provider registers.
// The libraries land in crates/koharu/resources/onnxruntime/ (gitignored),
// are bundled by the per-platform tauri.*.conf.json, and are copied into
// target/debug and target/release so `bun dev` and the loose release
// executable find them too.
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { gunzipSync, unzipSync } from 'fflate'

const VERSION = '1.22.0'
const DIRECTML_VERSION = '1.15.4'

type Files = Record<string, readonly [string, string]>
type Pkg = { name: string; url: string; sha256: string; kind: 'zip' | 'tgz'; files: Files }

const LICENSES: Files = {
  LICENSE: [
    'LICENSE-ONNXRuntime.txt',
    '2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c',
  ],
  'ThirdPartyNotices.txt': [
    'ThirdPartyNotices-ONNXRuntime.txt',
    'e9e90971a8e75a9a8ac0c6412e29c1202d079998389915aa485f46c816c3b4cc',
  ],
}

// package -> { url, sha256, files: member in the archive -> [name beside
// the executable, sha256] }. The DirectML redistributable package is
// large (every platform and the debug symbols); it downloads once and
// the hashes below keep later runs from fetching it again.
const WINDOWS: Pkg[] = [
  {
    name: 'Microsoft.ML.OnnxRuntime.DirectML',
    url: `https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime.directml/${VERSION}/microsoft.ml.onnxruntime.directml.${VERSION}.nupkg`,
    sha256: '29f9872d786236b79aa83f94482f3a17c14297e4833768d6d0ed4883ee732e60',
    kind: 'zip',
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
    kind: 'zip',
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
]

function tarball(name: string, sha256: string, files: Files): Pkg {
  const base = `onnxruntime-${name}-${VERSION}`
  const prefixed: Files = {}
  for (const [member, target] of Object.entries(files)) {
    prefixed[`${base}/${member}`] = target
  }
  return {
    name: base,
    url: `https://github.com/microsoft/onnxruntime/releases/download/v${VERSION}/${base}.tgz`,
    sha256,
    kind: 'tgz',
    files: prefixed,
  }
}

const MACOS: Record<string, Pkg> = {
  arm64: tarball('osx-arm64', 'cab6dcbd77e7ec775390e7b73a8939d45fec3379b017c7cb74f5b204c1a1cc07', {
    [`lib/libonnxruntime.${VERSION}.dylib`]: [
      'libonnxruntime.dylib',
      '2b885992d3d6fa4130d39ec84a80d7504ff52750027c547bb22c86165f19406a',
    ],
    ...LICENSES,
  }),
  x64: tarball('osx-x86_64', 'e4ec94a7696de74fb1b12846569aa94e499958af6ffa186022cfde16c9d617f0', {
    [`lib/libonnxruntime.${VERSION}.dylib`]: [
      'libonnxruntime.dylib',
      '283e595e61cf65df7a6b1d59a1616cbd35c8b6399dd90d799d99b71a3ff83160',
    ],
    ...LICENSES,
  }),
}

const LINUX: Record<string, Pkg> = {
  x64: tarball('linux-x64', '8344d55f93d5bc5021ce342db50f62079daf39aaafb5d311a451846228be49b3', {
    [`lib/libonnxruntime.so.${VERSION}`]: [
      'libonnxruntime.so',
      '3da6146e14e7b8aaec625dde11d6114c7457c87a5f93d744897da8781e35c673',
    ],
    'lib/libonnxruntime_providers_shared.so': [
      'libonnxruntime_providers_shared.so',
      'e4706ea02be3999167f000bb1ff7391c86e95d2d96f78eb33225c14b172a8451',
    ],
    ...LICENSES,
  }),
  arm64: tarball('linux-aarch64', 'bb76395092d150b52c7092dc6b8f2fe4d80f0f3bf0416d2f269193e347e24702', {
    [`lib/libonnxruntime.so.${VERSION}`]: [
      'libonnxruntime.so',
      '0afd69a0ae38c5099fd0e8604dda398ac43dee67cd9c6394b5142b19e82528de',
    ],
    'lib/libonnxruntime_providers_shared.so': [
      'libonnxruntime_providers_shared.so',
      '3b53a2c1f3ecb87dedaee20e2a6d4d9aaec133e3ec280e2b9cc34efbed7de423',
    ],
    ...LICENSES,
  }),
}

function packages(): Pkg[] {
  if (process.platform === 'win32') return WINDOWS
  const table = process.platform === 'darwin' ? MACOS : process.platform === 'linux' ? LINUX : null
  const pkg = table?.[process.arch]
  if (!pkg) {
    throw new Error(`no ONNX Runtime package for ${process.platform}/${process.arch}`)
  }
  return [pkg]
}

const PACKAGES = packages()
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

// Minimal ustar reader: enough for Microsoft's release tarballs, whose
// member names fit the 100-byte name field plus the prefix field.
function untar(bytes: Uint8Array, wanted: Set<string>): Record<string, Uint8Array> {
  const tar = gunzipSync(bytes)
  const text = new TextDecoder()
  const entries: Record<string, Uint8Array> = {}
  for (let offset = 0; offset + 512 <= tar.length; ) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) break
    const field = (start: number, length: number) =>
      text.decode(header.subarray(start, start + length)).replace(/\0.*$/, '')
    const prefix = field(345, 155)
    const name = prefix ? `${prefix}/${field(0, 100)}` : field(0, 100)
    const size = parseInt(field(124, 12).trim() || '0', 8)
    if (wanted.has(name)) {
      entries[name] = tar.subarray(offset + 512, offset + 512 + size)
    }
    offset += 512 + Math.ceil(size / 512) * 512
  }
  return entries
}

const upToDate = Object.values(FILES).every(([name, hash]) => {
  const file = path.join(dest, name)
  return existsSync(file) && sha256(readFileSync(file)) === hash
})

if (!upToDate) {
  mkdirSync(dest, { recursive: true })
  for (const pkg of PACKAGES) {
    console.log(`onnxruntime: downloading ${pkg.name}`)
    const response = await fetch(pkg.url)
    if (!response.ok) {
      throw new Error(`download failed: ${response.status} ${response.statusText}`)
    }
    const bytes = new Uint8Array(await response.arrayBuffer())
    check(pkg.name, bytes, pkg.sha256)
    const entries =
      pkg.kind === 'zip'
        ? unzipSync(bytes, { filter: (entry) => entry.name in pkg.files })
        : untar(bytes, new Set(Object.keys(pkg.files)))
    for (const [member, [name, hash]] of Object.entries(pkg.files)) {
      const data = entries[member]
      if (!data) throw new Error(`${member} missing from ${pkg.name}`)
      check(member, data, hash)
      writeFileSync(path.join(dest, name), data)
    }
  }
  console.log(`onnxruntime: ${VERSION} verified and extracted to ${dest}`)
}

// Beside the loose executables too (dev and release), creating the folders
// ahead of cargo so a clean build already finds the library on first run.
for (const profile of ['debug', 'release']) {
  const folder = path.join(root, 'target', profile)
  mkdirSync(folder, { recursive: true })
  for (const [name] of Object.values(FILES)) {
    copyFileSync(path.join(dest, name), path.join(folder, name))
  }
}
