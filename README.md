<p align="center">
  <img src="docs/comiceditor-logo.png" alt="Calcifer, logotipo de ComicEditor" width="128" height="128" />
</p>

<h1 align="center">ComicEditor</h1>

<p align="center">Editor y traductor de cómics occidentales con aprendizaje automático, escrito en <b>Rust</b>.</p>

<p align="center">
<a href="https://github.com/paconaranjo/ComicEditor/releases"><b>Descargar</b></a> · <a href="https://paconaranjo.github.io/ComicEditor/">Guía en español</a> · <a href="https://koharu.rs/">Documentación de Koharu</a> · <a href="https://github.com/koharu-rs/koharu">Proyecto original</a>
</p>

> [!WARNING]
> **Estado beta / pre-release.** ComicEditor está en desarrollo activo: las versiones publicadas son preliminares, pueden contener errores y el formato de proyecto puede cambiar. Haz copia de seguridad de tus proyectos antes de actualizar.

## Empezar en 1 minuto

1. Descarga la versión estable o una nightly desde [Releases](https://github.com/paconaranjo/ComicEditor/releases) (instalador y portable para Windows; nightly también para macOS Apple silicon, sin firma de Apple).
2. Crea un proyecto con las páginas del cómic y pulsa **Ejecutar**: Restaurar (opcional) → Detectar → OCR → Traducir → Rellenar.
3. Revisa en el **Guion** (estados, dudosos, **Revisar OCR** con recorte original) y exporta a imagen, CBZ/PDF o PSD por capas.

La [guía en español](https://paconaranjo.github.io/ComicEditor/) explica cada etapa con calma.

**ComicEditor** es un fork de [Koharu](https://github.com/koharu-rs/koharu), el traductor de manga local creado por Mayo Takanashi y sus colaboradores. Koharu está pensado para manga japonés, chino y coreano; este fork lo adapta a un flujo de edición de **cómics occidentales en español**, sobre todo traducción del inglés y el francés al español (EN/FR → ES), conservando la base, la atribución y la licencia del proyecto original.

El flujo completo corre en tu equipo: detección de viñetas y globos, OCR, traducción con modelos de lenguaje locales o proveedores en la nube con tu propia clave, limpieza del texto original (*inpainting*), colocación del texto traducido y exportación, incluida exportación PSD por capas para seguir editando en Photoshop.

> [!NOTE]
> Los modelos de visión y los LLM locales se ejecutan **en tu equipo** para mantener tus datos privados. Solo salen datos si configuras un proveedor en la nube (traducción u OCR) con tu propia clave.

<p align="center">
  <img src="docs/ComicEditor.gif" alt="ComicEditor traduciendo un cómic" width="900" />
</p>

## Qué añade este fork

### OCR para texto occidental

El OCR de manga original pega palabras y entra en bucle con créditos occidentales pequeños. ComicEditor añade reconocedores para alfabeto latino (inglés, español y francés), seleccionables en el selector de modelos:

- **RapidOCR PP-OCRv5 latin** — local, con ONNX Runtime; descarga bajo demanda.
- **Surya OCR 2.5** — local, vía GGUF; descarga bajo demanda. Sus pesos usan una licencia modificada OpenRAIL-M (gratis para investigación, uso personal y empresas pequeñas; revisa la etiqueta del selector).
- **Qwen3-VL 4B** — rescate local con la infraestructura GGUF + visión existente (Apache-2.0).
- **Mistral OCR** — en la nube, con tu propia clave (BYOK). Solo se envía el recorte de cada bloque de texto; la clave se guarda en Opciones → Proveedores.

Para manga en japonés, coreano o chino también está **PaddleOCR-VL 1.8 Manga** (Apache-2.0, GGUF local, descarga bajo demanda); no sustituye a RapidOCR para texto occidental.

Además, postproceso anti-bucle y de espacios pegados para todos los reconocedores. RapidOCR guarda su confianza por bloque: una lectura poco segura se marca **Dudoso** y el Guion avisa «OCR poco seguro», y una palabra que ningún diccionario (inglés, español o francés) conoce y se parece a una conocida avisa «Palabra dudosa del OCR», sin corregir nada en silencio. Los reconocedores que no dan confianza no inventan ninguna.

### Traducción con memoria de la serie

- **Glosario por serie**: términos origen → destino, o protegidos (no traducir, conservando el lettering original), guardados en el proyecto, con editor en el panel Guion e importación/exportación JSON. Al traducir solo entran al prompt los términos presentes en la página.
- **Memoria de traducción**: cada traducción asentada se registra; una línea repetida se reutiliza sin cargar el modelo y las entradas cercanas orientan el fraseo de la serie. Ver, filtrar, editar, importar y exportar desde el panel Guion.
- **Transcribir tomo**: preset de Ejecutar que corre solo Detectar + OCR sobre el proyecto completo, sin traductor, para leer un tomo anterior en su idioma; **Exportar transcripción** (panel Guion → Memoria) guarda cada globo con su número página-texto (`num`, por ejemplo `3-4`), origen y texto revisado, para construir el glosario de la serie fuera de la app y reimportarlo como memoria.
- **Corrector y revisión**: aprobación persistente por bloque, alternativas guardadas con intercambio, avisos de consistencia por página (mismo origen con otra traducción, glosario no aplicado, traducción igual al origen) y filtro por estado.
- **Buscar y corregir**: buscar/reemplazar en OCR, traducción o ambas, en la página o en todo el proyecto, con vista previa y un solo paso deshacible; sugerencias ortográficas EN/ES/FR que nunca corrigen solas; correcciones persistentes «siempre» que se aplican tras el OCR y tras la traducción; y marcado manual de bloques dudosos.

### Fusión occidental (experimental)

En Opciones → Etapas → Detector puedes elegir **Layout Mixto**: Koharu Layout HighRes sigue detectando el texto como siempre y el modelo RF-DETR Seg 2XL de meangrinch, entrenado también con cómic occidental, clasifica esos bloques como diálogo, narración u onomatopeya y los reagrupa solo en globos y viñetas que Koharu ya encontró; no crea cartelas ni viñetas nuevas, y un bloque ambiguo conserva la clasificación de Koharu. El resumen de Actividad dice cuántos clasificó, reagrupó y dejó ambiguos. La tercera opción, **Layout Occidental**, añade ogkalu (Apache-2.0, unos 168 MB bajo demanda verificados por SHA-256) para el texto que el modelo de regiones no ve —globos, texto en globo y texto libre—: las cajas de texto que Koharu no encontró se añaden como capas nuevas marcadas **Dudoso**, con su origen ogkalu registrado, se clasifican igual que las demás y entran al flujo normal de OCR, traducción, limpieza y numeración; las que coinciden con un bloque de Koharu no se duplican y la clase globo no crea capa. El modelo de regiones se descarga bajo demanda (unos 156 MB, ONNX verificado por SHA-256) y nunca viene incluido; sus pesos son **solo para uso académico y no comercial**.

### Organización pensada para cómics occidentales

- **Orden de lectura occidental** seleccionable (izquierda a derecha), además del orden manga original.
- **Numeración sencilla**: viñetas y textos cuentan por separado (1, 2, 3…), los globos no llevan número; visible en Capas, Guion («Viñeta 5 · Texto 4»), lienzo con marco fino siguiendo el contorno —punteado si la viñeta no tiene textos— y PSD con tipo (`#3 · Cartela`); al borrar o mover, renumera sola.
- **Historia por etapa y página**: cada resultado automático (Restaurar, Detectar, OCR, Traducir, Rellenar) es un paso propio en **Ver → Historia**, nombrado con su página —por ejemplo «Relleno · página 3»—, así un relleno fallido se revierte sin perder la traducción de esa página. Historia guarda los 100 pasos más recientes de la sesión.
- **Guion y lienzo sincronizados**: pasar el ratón o enfocar un bloque del Guion lo resalta en el lienzo, y seleccionar un texto en el lienzo desplaza el Guion hasta su bloque, desplegando su página y quitando el filtro de estado si lo ocultaba. Dentro de un campo del Guion, Tab o ↓ (al final del texto) va al siguiente bloque por revisar, Ctrl+Enter aprueba y sigue, y Ctrl+D marca o desmarca dudoso sin moverse; Ctrl+Shift+D sigue marcando dudoso y avanzando.
- **Colores de estado** en el panel Guion: OCR rojo, Dudoso ámbar, Pendiente gris, Traducido azul cielo, Protegido morado y Aprobado verde (el único verde). Las etiquetas que no uses (estado, numeración, tipo de texto y avisos) se pueden ocultar con el ojo de la leyenda o en Ajustes → Apariencia → Etiquetas visibles; ocultarlas no borra ni desactiva nada y se guarda en tu perfil, no en el proyecto.
- **Exportación PSD por capas** con carpetas numeradas con tipo, como `#4 · Globo`, limpieza enmascarada, original oculto y traducción editable, con marcas de aprobado y bloqueado y el diccionario de Photoshop en el idioma de cada capa (la traducción, en el idioma destino), con composición latina de izquierda a derecha para el texto occidental.
- **Barra flotante personalizable**: perfiles Occidental, Oriental y Especializada, cada uno con sus herramientas y su orden, mezclables desde el catálogo (✎ Personalizar en la propia barra o en Ajustes → Apariencia → Barra flotante). El orden de lectura de Ajustes → Etapas elige Occidental u Oriental por defecto; Especializada se elige a mano y trae Opacidad y Contrastar. Máximo seis herramientas visibles y el resto en «Más herramientas»; grupo vacío y restablecer por perfil incluidos.
- Favoritos y recomendados por idioma en el selector de modelos, etiquetas ordenadas por flujo de trabajo y nombre personalizado del agente.
- Modelos locales incorporados desde Koharu: Sakura 14B v2.0 Beta 1 (**solo uso no comercial**; japonés → chino simplificado) para traducir, y Muse Glimmer 1.5 30B (también su variante sin censura) e Inkling 2 Mini como modelos generales.

### Guion y revisión

- **Guion compacto**: barra adaptativa según el ancho, contadores por estado, progreso de aprobados, numeración sencilla en círculo rosa (`1-1` en panel ancho, con explicación al pasar el ratón), acciones solo en el bloque activo y cabeceras de página plegables que se quedan fijas al desplazar.
- **Revisar OCR**: botón junto a Traducir que muestra el recorte original ampliado sobre el OCR editable; **Correcto** aprueba y avanza, **Siguiente dudoso** marca y avanza, con contador de revisados por página.
- **Actividad consultable**: resumen de la última etapa junto a «Página N», desplegable sin empujar el Guion, con el detalle completo de detección y rescates.
- **Aviso al exportar** si algún bloque visible tiene opacidad menor del 100 % en Capas, con lista de afectados y opción de volver a corregirlos.

### Restaurar: limpieza y escalado de página

Nueva primera etapa de **Ejecutar** (Restaurar → Detectar → OCR → Traducir → Rellenar), opcional en cada ejecución, para que la detección no trabaje sobre escaneos con artefactos JPEG, trama de semitonos o baja resolución:

- Preajustes *Solo limpiar*, *Limpiar + escalar cómic*, *Escalar foto* y *Personalizado*, con cadena de modelos editable: añadir, quitar, reordenar arrastrando o con flechas y marcar favoritos.
- Modelos ONNX descargados en el primer uso: **1xDeJPG** y **Bendel Halftone** (CC BY 4.0), **2x AnimeSharpV3** y **4x UltraSharp** (CC BY-NC-SA 4.0, **solo uso no comercial**; el selector lo avisa antes de descargar), y la selección curada **MangaJaNai/IllustrationJaNai** de the-database (CC BY-NC 4.0, **solo uso no comercial**): MangaJaNai automático en blanco y negro 2x (elige el modelo según la altura de la página, 1200p–2048p), IllustrationJaNai V3detail/V3denoise 2x en color e IllustrationJaNai V1 4x. Se descargan de la release ONNX fijada verificando su SHA-256.
- **Modelos propios ONNX**: añade un archivo `.onnx` o una carpeta entera (se escanea buscando modelos); se copian a la carpeta de ComicEditor, se agrupan por escala 1x/2x/4x detectada en el nombre y los dudosos piden elegir escala. Deben ser imagen a imagen RGB.
- Tope de tamaño editorial por ancho máximo y/o ppi máximo, conservando la proporción y sin recortar.
- Vista previa antes/después sobre el lienzo, con divisor arrastrable y zoom con la rueda del ratón; aplicar o descartar antes de detectar. El resultado queda como capa **Restaurada**; restaurar de nuevo parte siempre del original intacto.
- **GPU con DirectML** en Windows (cualquier GPU DirectX 12, sin instalar CUDA ni cuDNN), con respaldo automático en CPU. La actividad muestra el proveedor y el progreso real por teselas.

### Galería occidental y Mis páginas

La Galería pone primero **Mis páginas**, después el cómic occidental y los catálogos y tiendas, y al final los sitios de manga y manhwa integrados. Con **Añadir página propia** puedes pegar la dirección de cualquier serie: ComicEditor lee solo esa página cuando se lo pides, busca sus tomos o capítulos y sus portadas en los datos estructurados, OpenGraph y enlaces de la página, y te deja corregir la lista antes de guardarla. Los tomos de una página propia se abren en su sitio; los capítulos de un sitio integrado siguen abriéndose en el lector. **Comprobar tomos nuevos** vuelve a leer la página solo cuando pulsas el botón.

### Identidad y datos propios

- Logotipo Calcifer fijo y **sin botón de donar** (el patrocinio del proyecto original sigue enlazado más abajo).
- Actualizador propio firmado: **Ayuda → Buscar actualizaciones** comprueba las versiones de ComicEditor (nunca las de Koharu ni las nightly) y, cuando la versión publicada trae manifiesto firmado, descarga e instala verificando la firma antes de reiniciar. No se conecta al arrancar ni instala nada sin que lo elijas; si no hay manifiesto firmado, abre la página de descarga.
- **Carpeta de datos propia**, con migración automática desde la de Koharu sin perder modelos, configuración ni claves: `%LOCALAPPDATA%\ComicEditor\store` y `~/.comiceditor` en Windows, con carpeta personalizada opcional en Opciones → Apariencia → Carpeta de datos.
- Acerca de con créditos del fork y envío de comentarios mediante GitHub Issues.

## Funciones heredadas de Koharu

- Proyectos desde imágenes PNG, JPEG, WebP, AVIF y JPEG XL, archivos comprimidos y PDF, con tiras largas de webtoon cortadas en páginas y perfiles ICC incrustados convertidos a sRGB
- Proceso selectivo de detección, OCR, traducción y relleno, por página o por proyecto completo
- Detección y segmentación de viñetas, globos de diálogo, texto y efectos de sonido
- Inferencia local GGUF y proveedores alojados para traducción con LLM, incluidos inicios de sesión con ChatGPT, GitHub Copilot y Grok, proveedores con clave propia (OpenAI, Anthropic, Gemini, DeepSeek, Mistral, OpenRouter, Groq, entre otros) y autoalojados (Ollama, LM Studio)
- Relleno generativo (*inpainting*) para eliminar el texto original y reconstruir el dibujo
- Lienzo acelerado por GPU con herramientas estilo Photoshop y presión de lápiz
- Formación y maquetación de texto multilingüe con ajuste automático
- Exportación a PNG, JPEG, WebP, AVIF, JPEG XL, CBZ, PDF y PSD por capas
- Lector para leer un proyecto como un libro, de dos en dos páginas
- Flujo guiado por agentes con servidor MCP
- Panel de Photoshop (UXP, en `photoshop-uxp/`): lista las páginas del proyecto abierto, abre cada una como PSD editable desde Photoshop, trae a ese PSD los textos, estilos y posición cambiados en ComicEditor y envía de vuelta los cambiados en Photoshop, con elección por globo si ambos lados tocaron lo mismo, por un puente local con código de emparejamiento (Opciones → Servidores).

La [documentación de Koharu](https://koharu.rs/) describe estas funciones en detalle; ten en cuenta que describe el proyecto original, no los añadidos de este fork.

## Requisitos

- **Windows 10/11 de 64 bits** es la plataforma de desarrollo y prueba de este fork. El código heredado de Koharu también compila para macOS (Apple silicon) y Linux, pero las funciones del fork no están probadas ahí.
- Una GPU ayuda mucho: CUDA, ROCm/HIP o Vulkan para los modelos heredados, y cualquier GPU DirectX 12 para la etapa Restaurar (DirectML). Sin GPU, todo funciona en CPU, más lento. Para CUDA basta una GPU Turing o posterior con controlador R580 o posterior (CUDA 13.0).
- Espacio en disco para los modelos que descargues bajo demanda (OCR, traducción, restauración).

## Instalación

Descarga el instalador de Windows desde la [página de lanzamientos de ComicEditor](https://github.com/paconaranjo/ComicEditor/releases). Recuerda que son versiones **pre-release**: preliminares y no listas para producción.

Si ya usabas Koharu, al primer arranque ComicEditor migra tus modelos, configuración y claves a su propia carpeta de datos; cierra Koharu antes de ese primer arranque.

## Uso básico

1. Crea un proyecto desde las páginas del cómic (imágenes, comprimido o PDF).
2. En **Ejecutar**, elige las etapas: Restaurar (opcional), Detectar, OCR, Traducir y Rellenar, para la página seleccionada o todo el proyecto.
3. Revisa el resultado en el panel **Guion**: corrige el OCR y la traducción, usa el glosario y la memoria de la serie, marca dudosos y aprueba bloques.
4. Ajusta el texto en el lienzo y exporta: imagen aplanada, CBZ/PDF o PSD por capas para Photoshop. Si instalas el panel de Photoshop (`photoshop-uxp/README.md`), puedes abrir cada página como PSD editable sin salir de Photoshop, emparejándolo con el código de Opciones → Servidores.

## Compilar desde el código

Requisitos previos:

- [Rust](https://www.rust-lang.org/tools/install) 1.97.1 o posterior (edición Rust 2024)
- [Bun](https://bun.sh/) 1.3.14 o posterior
- [LLVM](https://llvm.org/) 22.1.8 o posterior (con `clang-cl` en Windows)
- [CMake](https://cmake.org/) y [Ninja](https://ninja-build.org/) en Windows
- [NASM](https://www.nasm.us/) en x86-64

En Windows se compila desde **PowerShell** (GitHub Desktop solo clona y actualiza; no compila). En una laptop limpia, instala las herramientas una vez:

```powershell
winget install -e --id Git.Git
winget install -e --id Oven-sh.Bun
winget install -e --id Rustlang.Rustup
winget install -e --id Kitware.CMake
winget install -e --id LLVM.LLVM
winget install -e --id NASM.NASM
winget install -e --id Microsoft.VisualStudio.2022.BuildTools --override "--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
```

Cierra y abre PowerShell para que las herramientas queden en el PATH, clona y compila:

```powershell
git clone https://github.com/paconaranjo/ComicEditor.git
cd ComicEditor
bun install     # dependencias
bun dev         # desarrollo, para probar cambios
bun run build   # build de release con instaladores
```

Si `clang-cl` o `nasm` no se reconocen, añade su carpeta al PATH de esa ventana, por ejemplo `$env:Path = "C:\\Program Files\\LLVM\\bin;" + $env:Path`, y repite el comando.

El ejecutable se escribe en `target/release`. Para compilar solo el `.exe`, sin instaladores: `bun run build -- --no-bundle`. La primera vez, `bun run fetch:ort` descarga ONNX Runtime con DirectML para la etapa Restaurar.

## Licencias de los modelos

ComicEditor no incluye los modelos: se descargan bajo demanda y cada uno conserva su licencia. En particular:

- **2x AnimeSharpV3** y **4x UltraSharp**: CC BY-NC-SA 4.0 — **uso no comercial**. El selector de Restaurar lo indica antes de descargarlos.
- **1xDeJPG** y **Bendel Halftone**: CC BY 4.0.
- **MangaJaNai / IllustrationJaNai** (the-database; conversión ONNX de Lolle2000la): CC BY-NC 4.0 — **uso no comercial**, con atribución. El selector de Restaurar lo indica antes de descargarlos.
- **Surya OCR 2.5**: licencia modificada OpenRAIL-M, con límites para uso comercial.
- **RF-DETR Seg 2XL Comic Layout** (meangrinch, modelo de regiones occidental): **solo uso académico y no comercial**. La nota bajo el selector de Detector lo indica antes de descargarlos; nunca se incluye en el instalador.
- Los demás modelos (detección, OCR manga, relleno y LLM) se rigen por las licencias de sus autores; revisa la ficha de cada modelo antes de un uso comercial.

Los diccionarios ortográficos completos (inglés, español y francés) tampoco vienen incluidos: se descargan bajo demanda desde el repositorio de diccionarios de LibreOffice, en una revisión fijada y verificados por SHA-256, la primera vez que se revisa el OCR o se pasa la ortografía. Cada uno conserva su licencia: inglés, los avisos permisivos de SCOWL; español, GPL-3.0 o posterior, LGPL-3.0 o posterior, o MPL-1.1 o posterior, a elegir; francés, MPL-2.0.

## Créditos

ComicEditor es un fork de [Koharu](https://github.com/koharu-rs/koharu), creado por **Mayo Takanashi** y sus colaboradores. Todo el mérito de la base —detección, OCR manga, relleno, lienzo, maquetación y exportación— es suyo.

Si Koharu te resulta útil, considera patrocinar el proyecto original:

- [GitHub Sponsors](https://github.com/sponsors/mayocream)
- [Patreon](https://www.patreon.com/mayocream)

## Licencia

Copyright 2025-2026 Mayo Takanashi y los colaboradores de Koharu.

ComicEditor es un fork de Koharu. Koharu tiene doble licencia bajo la [Licencia MIT](LICENSE-MIT) o la
[Licencia Apache, versión 2.0](LICENSE-APACHE), a tu elección.
