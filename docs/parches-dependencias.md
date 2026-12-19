# Parches y pins de dependencias

Inventario de las dependencias que no vienen de una versión estable normal de
crates.io/npm: forks o repositorios Git fijados por `rev`, versiones
prerelease (alpha/beta/rc) y pins exactos (`=` en Cargo, versión sin `^` en
npm). El objetivo es que cada una tenga un motivo comprobable o quede marcada
como **por confirmar**, para poder retirar el parche cuando el arreglo llegue
a la versión publicada.

- **Base revisada:** `main` en `992e274953be084f719492053988a36b68a8455f`.
- **Fecha de revisión:** 2026-12-18.
- **Próxima revisión:** 2027-01-18, o antes si se toca alguna de estas
  dependencias o si upstream Koharu publica un parche que las mueva.
- **Alcance:** `Cargo.toml` raíz (workspace y `[patch.crates-io]`),
  `crates/*/Cargo.toml`, `package.json` raíz y `packages/*/package.json`.
  En los `crates/*` y `packages/*` no hay ningún `git =` ni prerelease propio:
  todo sale del manifiesto raíz, salvo los `@tauri-apps/*` alpha de
  `packages/koharu` y `packages/ipc`. Las versiones con rango normal (`^`,
  `0.25.10`, etc.) no se listan.
- **Motivo:** solo se escribe lo que dice un comentario del propio manifiesto
  (con su referencia) o lo que se deduce de compartir `rev`. Si el manifiesto
  no lo explica, pone «por confirmar»: no se inventa.

## Forks y dependencias Git (Cargo)

| Dependencia | Dónde | Origen | Rev | Motivo verificable | Riesgo al actualizar |
|---|---|---|---|---|---|
| `craft-psd` | `Cargo.toml` workspace | <https://github.com/storytold/craft-libs> | `f116cce875594b8012b772b1a9d0f1854973da2e` | Por confirmar: sin comentario en el manifiesto. | PSD: puede cambiar la escritura/lectura de PSD sin aviso de versión; probar exportar e importar PSD. |
| `koharu-extensions` | `Cargo.toml` workspace | <https://github.com/koharu-rs/extensions> | `ca44f2426171b1d31e7e0f7b1106496bfa6171eb` | Por confirmar: sin comentario en el manifiesto. Es del propio upstream Koharu, no un fork de terceros. | Extensiones: un rev nuevo puede cambiar la API que consume la app; revisar el diff del repo antes de moverlo. |
| `tauri`, `tauri-build`, `tauri-plugin`, `tauri-runtime-cef` y parche de `tauri`, `tauri-plugin`, `tauri-utils` | `Cargo.toml` workspace y `[patch.crates-io]` | <https://github.com/mayocream/tauri> | `cdbca35e995ceac70c0209eb0e365e29cf125c16` | Rama v3 de Tauri con arreglos, según el comentario del manifiesto: segunda instancia que sale en silencio y pasa sus archivos a la instancia en marcha (RUST-F0, #1775), asociación «Alternate» solo en «Abrir con» de Windows (#1775), teclas no manejadas de un navegador sin ventana fuera del menú principal de macOS, destrucción de la fuente de trabajo GLib que dejaba girando el hilo principal en Linux (#1535, hasta que CEF publique crrev.com/c/8829952) y menú de clic derecho sin Atrás/Adelante/Imprimir/Ver código fuente. `tauri-build`, `tauri-plugin` y `tauri-runtime-cef` no tienen comentario propio: comparten el rev. | Alto: es el shell de escritorio (CEF). Mover el rev puede reintroducir cualquiera de esos fallos o romper el arranque en Windows/macOS/Linux; exige probar segunda instancia, apertura de archivos y menú contextual en las tres plataformas. |
| `tauri-cli` (herramienta) | `package.json` raíz, script `postinstall` | <https://github.com/mayocream/tauri> | `cdbca35e995ceac70c0209eb0e365e29cf125c16` | Sin comentario en `package.json`; es el mismo rev que `tauri` de arriba, así que la CLI y la librería van a la par. | Si se mueve `tauri` y no la CLI (o al revés), `bun dev`/`bun run build` pueden fallar o generar un bundle distinto. Mover siempre juntos. |
| `tauri-plugin-log`, `tauri-plugin-opener`, `tauri-plugin-process`, `tauri-plugin-single-instance`, `tauri-plugin-updater`, `tauri-plugin-window-state` | `Cargo.toml` workspace | <https://github.com/mayocream/plugins-workspace> | `8128190f25e7178bed52e090df68e1c462def147` | Rama v3 de plugins-workspace; el comentario del manifiesto solo justifica `opener`: su scope pasa a ser `serde_json::Value` en lugar de `acl::Value` (tauri-apps/tauri#15484). Los demás plugins comparten rev sin motivo propio escrito: por confirmar uno a uno. | Alto: opener, single-instance y updater tocan apertura de archivos/URLs, segunda instancia y actualizaciones. Mover en bloque con el rev de `tauri` y probar esos tres flujos. |
| `winit-gtk4` (parche) | `Cargo.toml` `[patch.crates-io]` | <https://github.com/mayocream/winit-gtk4> | `2a0f06032fbeeb5f33965059b033eb9b6be0c4a5` | Según el comentario: la 0.1.0 publicada con dos arreglos del fork — ventanas X11 escaladas por el DPI de fuente que fijan las escalas fraccionarias de KDE (#1425) y método de entrada para el backend GTK 4 (teclas muertas, Compose, IBus y Fcitx escriben en la app en Linux). | Solo Linux: volver a la publicada puede romper la escritura con teclas muertas/IBus y el escalado en KDE. No se puede verificar desde Windows. |
| `winit-win32` (parche) | `Cargo.toml` `[patch.crates-io]` | <https://github.com/mayocream/winit-gtk4> (otra rama del mismo fork) | `2fea0f2c10729ba605b58a74a2e4176f7f3a67a9` | Según el comentario: la 0.31.0-beta.5 publicada con rust-windowing/winit#4798 — en Windows, activar el método de entrada retenía el lock de estado de la ventana y un mensaje que lo pedía colgaba la app (#1542). | Windows: sin el parche puede volver el cuelgue al escribir con IME. Ojo: mismo repo que `winit-gtk4` pero rev distinto; no unificar sin comprobar. |
| `wgpu` (parche) | `Cargo.toml` `[patch.crates-io]` (workspace declara `wgpu = "30.0.1"`) | <https://github.com/mayocream/wgpu> | `fc73f40c628a5d8cbd150f73dda0e9a68054ce64` | Según el comentario: la 30.0.2 publicada con dos arreglos — gfx-rs/wgpu#9029 (en Windows, Vulkan perdía el dispositivo si el acquire de un frame esperaba más de 1 s, como cuando un modelo ocupa la GPU, #1408) y gfx-rs/wgpu#10124 (el primer descriptor pool sin tamaños, prohibido por Vulkan < 1.3.215, crasheaba drivers Intel antiguos en Windows al arrancar). **Discrepancia por confirmar:** el comentario dice 30.0.2 y el workspace declara 30.0.1. | Alto en Windows/DirectML-Vulkan: puede volver la pérdida de dispositivo con modelos largos o el crash con Intel antiguo. Probar Restaurar/OCR con GPU ocupada y arranque en Intel viejo si hay acceso. |
| `imageproc` (parche) | `Cargo.toml` `[patch.crates-io]` (workspace declara `imageproc = "0.27.0"`) | <https://github.com/mayocream/imageproc> | `8c64b41c0c715449b250d6c4e06516fe8310a7fa` | Según el comentario: la 0.27.0 publicada con image-rs/imageproc#824 — `connected_components` hacía panic cuando cada píxel empezaba su propio componente, como en la máscara de glifos 1×1 de la detección de layout. | Detección de layout/OCR: sin el parche, una máscara degenerada puede tumbar el proceso con panic. Retirar solo cuando #824 esté en una versión publicada. |

## Prerelease y pins exactos (Cargo)

| Dependencia | Dónde | Origen | Versión | Motivo verificable | Riesgo al actualizar |
|---|---|---|---|---|---|
| `ort` | `Cargo.toml` workspace | crates.io | `=2.0.0-rc.10` | Comentario del manifiesto: ONNX Runtime para el reconocedor PP-OCR occidental; fijado porque las release candidates de la 2.0 cambian la API entre versiones. Además se carga en runtime (`load-dynamic`), nunca enlazado: la librería estática precompilada es MD_DynamicRelease y todo el C++ estático de la app enlaza el MT_StaticRelease de CEF, así que enlazarla falla con LNK2038 en Windows. | OCR occidental y DLL de ONNX Runtime: cada rc puede cambiar API y la DLL que trae `bun run fetch:ort`. Actualizar junto con el fetch y probar OCR occidental en Windows. |
| `rig-agent`, `rig-core`, `rig-memory`, `rig-reqwest` | `Cargo.toml` workspace | crates.io | `=0.48.0-rc.1` | Comentario del manifiesto: «rig breaks its API in every release». Los cuatro van con el mismo pin exacto. | Traducción/LLM y agente: subir puede exigir cambios de código en `koharu-llm`/`koharu-agent`. Mover los cuatro a la vez. |
| `specta` | `Cargo.toml` workspace | crates.io | `=2.0.0-rc.28` | Por confirmar: sin comentario en el manifiesto. | IPC: genera los tipos que cruzan a TypeScript (`protocol.ts` es generado). Un cambio puede regenerar el protocolo y romper la UI; revisar el diff generado. |
| `specta-serde`, `specta-typescript`, `specta-util` | `Cargo.toml` workspace | crates.io | `=0.0.15` (pin exacto, no prerelease) | Por confirmar: sin comentario. Van junto a `specta` rc.28. | Mismo riesgo que `specta`; mover el conjunto, no por separado. |
| `winit`, `winit-common` | `Cargo.toml` workspace | crates.io | `=0.31.0-beta.5` | Comentarios del manifiesto: `winit` es «the winit tauri-runtime-cef pins, which it does not re-export» (tipos nativos de ventana/evento de `Cef::on_window_event`); `winit-common` es el keymap XKB con el que `winit-gtk4` hace sus teclas físicas. | Ventana/eventos del shell CEF: debe coincidir con lo que fija `tauri-runtime-cef`. No subir sin mover el rev de `mayocream/tauri`. |
| `cef` | `Cargo.toml` workspace | crates.io | `=156.6.1` (pin exacto) | Comentario del manifiesto: frames de CEF como texturas GPU; «tauri-runtime-cef pins this version». | Shell CEF y paquete portable: la lista de archivos del portable es la de CEF 156. Cambiar de versión exige rehacer esa lista y probar el portable sin Visual C++ instalado. |

## Prerelease y pins exactos (npm)

| Dependencia | Dónde | Origen | Versión | Motivo verificable | Riesgo al actualizar |
|---|---|---|---|---|---|
| `@tauri-apps/api` | `packages/koharu/package.json`, `packages/ipc/package.json` | npm | `3.0.0-alpha.3` | Por confirmar: `package.json` no lleva comentarios. Es la línea v3, la misma que el fork `mayocream/tauri` de arriba, pero eso no está escrito en ningún manifiesto. | Puente UI↔Rust: debe casar con el rev de `tauri`. Mover junto con él y probar IPC, eventos y comandos. |
| `@tauri-apps/plugin-opener`, `@tauri-apps/plugin-process`, `@tauri-apps/plugin-updater` | `packages/koharu/package.json` | npm | `3.0.0-alpha.3` | Por confirmar: sin comentario. Contrapartes JS de los plugins Rust del fork `mayocream/plugins-workspace`. | Apertura de archivos/URLs, reinicio y actualizaciones desde la UI; mover con los plugins Rust. |
| `@actions/artifact`, `fflate`, `playwright`, `release-please` | `package.json` raíz (devDependencies) | npm | `6.3.1`, `0.8.4`, `1.66.0`, `17.12.0` (exactas, sin `^`) | Por confirmar: sin comentario. | Solo tooling/CI y releases; riesgo bajo, pero un salto puede cambiar artefactos de CI o el flujo de release. |
| `mint` | `packages/docs/package.json` (devDependencies) | npm | `4.3.165` (exacta) | Por confirmar. | Solo la documentación; riesgo bajo. |
| `recharts` | `packages/ui/package.json` | npm | `3.11.3` (exacta) | Por confirmar. | Gráficos de la UI; riesgo bajo-medio visual. |
| `overrides`: `react`, `sharp` | `package.json` raíz | npm | `^19.3.1`, `^0.35.5` | Por confirmar: fuerza esas versiones en todo el árbol sin motivo escrito. | Quitar el override puede meter otra copia de React (fallos de hooks) o cambiar `sharp`; comprobar el árbol antes de tocarlo. |

## Cómo mantener esta matriz

- Al añadir, mover o quitar un fork Git, un prerelease o un pin exacto,
  actualizar esta tabla en el mismo cambio, con el motivo en el comentario del
  manifiesto si es posible.
- Para regenerar el inventario:

  ```sh
  rg -n 'git =|-(rc|alpha|beta)\.|version = "=' Cargo.toml crates/*/Cargo.toml
  rg -n '"[^"]+": "(\d+\.\d+\.\d+(-(rc|alpha|beta)[^"]*)?)"' package.json packages/*/package.json
  ```

- Un parche se retira cuando el arreglo está en una versión publicada y se ha
  probado el flujo que lo motivaba (la columna de riesgo dice cuál). Hasta
  entonces, «por confirmar» significa que nadie ha escrito el motivo, no que
  sobre.
