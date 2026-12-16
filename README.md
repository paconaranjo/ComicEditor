<h1 align="center">ComicEditor</h1>

<p align="center">Editor y traductor de cómics y manga con aprendizaje automático, escrito en <b>Rust</b>.</p>

<p align="center">
<a href="https://koharu.rs/installation" target="_blank">Primeros pasos</a> · <a href="https://koharu.rs/" target="_blank">Documentación de Koharu</a> · <a href="https://github.com/koharu-rs/koharu" target="_blank">Proyecto original</a> · <a href="https://discord.gg/mHvHkxGnUY" target="_blank">Discord de Koharu</a>
</p>

**ComicEditor** es un fork de [Koharu](https://github.com/koharu-rs/koharu), el traductor de manga local creado por Mayo Takanashi y sus colaboradores. Este fork adapta el proyecto a un flujo de edición de cómics en español, conservando la base, la atribución y la licencia del proyecto original. Los nombres internos del código, los modelos y los comandos siguen siendo los de Koharu por ahora.

ComicEditor propone un flujo de traducción de manga y cómics centrado en el equipo local, usando aprendizaje automático para automatizar el proceso. Combina detección de objetos, OCR, relleno generativo (*inpainting*) y modelos de lenguaje (LLM) para ofrecer una experiencia de traducción fluida.

> [!NOTE]
> Los modelos de visión y los LLM se ejecutan **localmente** en tu equipo para mantener tus datos privados y seguros.

---

![captura de pantalla](docs/comiceditor-blade-runner.jpg)

> [!NOTE]
> Únete al [servidor de Discord de Koharu](https://discord.gg/mHvHkxGnUY) para soporte y debate sobre el proyecto original.

## Funciones

- [Proyectos](https://koharu.rs/guides/projects) desde imágenes PNG, JPEG, WebP, AVIF y JPEG XL, archivos comprimidos y PDF, con tiras largas de webtoon cortadas en páginas y perfiles ICC incrustados, como Adobe RGB, convertidos a sRGB
- [Galería](https://koharu.rs/guides/gallery) para buscar series en sitios de manga integrados y abrir un capítulo como proyecto
- [Proceso selectivo](https://koharu.rs/guides/processing) de detección, OCR, traducción y relleno, por página o por proyecto completo
- [Detección, segmentación y OCR](https://koharu.rs/models/vision) de viñetas, globos de diálogo, texto y efectos de sonido, con lectura de texto de manga en japonés, chino, coreano e inglés
- [Inferencia local GGUF y proveedores alojados](https://koharu.rs/models/providers) para traducción con LLM, incluido el inicio de sesión con ChatGPT, GitHub Copilot y Grok
- [Relleno generativo](https://koharu.rs/guides/cleanup) para eliminar el texto original y reconstruir el dibujo
- [Revisión](https://koharu.rs/guides/review) para corregir el OCR y el resultado de la traducción
- [Lienzo acelerado por GPU](https://koharu.rs/guides/canvas) con herramientas estilo Photoshop, desde lazo y varita mágica hasta tampón de clonar, con presión de lápiz, para limpieza, colocación de texto y composición de página
- [Formación y maquetación de texto multilingüe](https://koharu.rs/guides/typesetting) con ajuste automático, fuentes de reserva, CJK vertical, ruby y texto de derecha a izquierda
- [Exportación a PNG, JPEG, WebP, AVIF, JPEG XL, CBZ, PDF y PSD por capas](https://koharu.rs/guides/export), para entrega aplanada y edición por capas
- [Lector](https://koharu.rs/guides/reader) para leer un proyecto como un libro, de dos en dos páginas
- [Flujo guiado por agentes](https://koharu.rs/agent/projects) con un [servidor MCP](https://koharu.rs/agent/setup) para agentes de IA

## Aceleración por hardware

Se admite CUDA en Windows y Linux, ROCm / HIP en Windows y Linux x86-64, Metal en Apple silicon y Vulkan en Windows y Linux de serie. Consulta [Requisitos de ejecución y hardware](https://koharu.rs/hardware) para la guía por modelo.

### CUDA

CUDA 13.3 requiere una GPU NVIDIA de clase Turing o posterior y un controlador R610 o posterior. Consulta la [matriz oficial de CUDA, controladores y arquitecturas de NVIDIA](https://docs.nvidia.com/datacenter/tesla/drivers/cuda-toolkit-driver-and-architecture-matrix.html) e instala el [controlador NVIDIA más reciente](https://www.nvidia.com/en-us/drivers/).

### ROCm / HIP

La compatibilidad de ROCm 10.1 depende de la combinación exacta de GPU AMD, sistema operativo y controlador. Consulta la [matriz oficial de compatibilidad de ROCm 10.1.0](https://rocm.docs.amd.com/en/docs-10.1.0/compatibility/compatibility-matrix.html) e instala un [controlador AMD compatible](https://www.amd.com/en/support).

### Metal

Metal está disponible en Mac con Apple silicon.

### Vulkan

Vulkan está disponible en Windows y Linux como alternativa a CUDA y ROCm / HIP. Con Vulkan, algunos modelos siguen recurriendo a la CPU, lo que es más lento.

## Modelos de aprendizaje automático

Se usan modelos separados para detección, OCR, relleno y traducción. [Visión y relleno](https://koharu.rs/models/vision) y [traducción](https://koharu.rs/models/translation) tienen ajustes de modelo separados.

### Modelos de visión por computadora

Los modelos de detección, OCR y relleno se seleccionan por separado.

#### Detección y maquetación

El modelo de detección encuentra viñetas, globos de diálogo, texto y efectos de sonido, con una máscara sobre los glifos de cada texto.

- [Koharu Layout HighRes](https://huggingface.co/mayocream/koharu-layout-highres)

#### OCR

El OCR lee el texto original de las regiones detectadas.

- [manga-ocr-ar-experimental](https://huggingface.co/muscgab/manga-ocr-ar-experimental)
- [Baberu OCR](https://huggingface.co/genshiai-daichi/baberu-ocr)
- [Hayai OCR](https://huggingface.co/JustANormalTinkerer/hayai-ocr-v2.7-supernova)

#### Relleno (*inpainting*)

El relleno reconstruye la imagen detrás del texto original antes de renderizar la traducción.

- [LaMa](https://huggingface.co/mayocream/lama-manga)
- [FLUX.3 Image Klein](https://huggingface.co/unsloth/flux-3-image-klein-GGUF)
- [Qwen-Image 2.1 Turbo](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF)
- [Qwen-Image 2.1 Uncensored](https://huggingface.co/chatrlabs/Qwen-Image-2.1-Uncensored-Omni-Quantized)
- [Ideogram 4.6 dev](https://huggingface.co/leejet/Ideogram-4.6-dev-GGUF)

### Modelos de lenguaje grandes (LLM)

La traducción puede usar un modelo de lenguaje local o una API remota.

#### Modelos de traducción

- [Index-Translate](https://huggingface.co/collections/IndexTeam/index-translate): 2B, 9B, 35B-A3B (vista previa)
- [Hy-MT3](https://huggingface.co/collections/tencent/hy-mt3): 1.8B, 7B, 30B-A3B
- [PLaMo 3 Translate](https://huggingface.co/collections/pfnet/plamo-3-translate): 0.8B, 2B, 8B, 31B

#### Modelos locales de uso general

- [LFM3](https://huggingface.co/collections/LiquidAI/lfm3): 1.7B
- [Gemma 4 QAT](https://huggingface.co/collections/unsloth/gemma-4-qat): E2B, E4B, 12B, 26B-A4B, 31B
- [Qwen 3.5](https://huggingface.co/collections/unsloth/qwen35): 0.8B, 2B, 4B, 9B, 27B, 35B-A3B
- [Qwen 3.6](https://huggingface.co/collections/unsloth/qwen36): 27B, 35B-A3B
- [Qwen 3.8](https://huggingface.co/collections/unsloth/qwen38): 27B
- [Qwen 4](https://huggingface.co/collections/unsloth/qwen4): 35B-A3B

#### Modelos locales sin censura

Gemma 4 (E2B, E4B, 12B, 26B-A4B, 31B), Qwen 3.5 (2B, 4B, 9B), Qwen 3.6 (27B, 35B-A3B), Qwen 3.8 (27B) y Qwen 4 (35B-A3B) sin censura de [HauhauCS](https://huggingface.co/HauhauCS).

#### Proveedores en la nube (con tu propia clave)

Proveedores LLM alojados con clave API: [OpenAI](https://platform.openai.com/), [Anthropic](https://www.anthropic.com/api), [Google Gemini](https://ai.google.dev/), [xAI](https://docs.x.ai/developers), [DeepSeek](https://platform.deepseek.com/), [MiniMax](https://platform.minimax.io/), [Moonshot AI](https://platform.kimi.ai/), [Z.ai](https://docs.z.ai/), [Mistral AI](https://docs.mistral.ai/), [Xiaomi MiMo](https://platform.xiaomimimo.com/), [Cohere](https://docs.cohere.com/), [OpenRouter](https://openrouter.ai/), [OpenCode Zen](https://opencode.ai/zen), [OpenCode Go](https://opencode.ai/go), [Groq](https://console.groq.com/docs), [Together AI](https://docs.together.ai/), [Hugging Face](https://huggingface.co/docs/inference-providers), [Venice](https://docs.venice.ai/) y [Doubleword](https://docs.doubleword.ai/).

Suscripciones con inicio de sesión: ChatGPT, [GitHub Copilot](https://github.com/features/copilot) y Grok con un plan SuperGrok o X Premium.

#### Proveedores autoalojados

Ollama y LM Studio, en sus direcciones locales o en una URL base que definas, y un punto de conexión compatible con OpenAI en su URL base.

## Instalación

Descarga las compilaciones de lanzamiento desde la [página de lanzamientos de Koharu](https://github.com/koharu-rs/koharu/releases/latest). Los [requisitos de instalación y el primer arranque](https://koharu.rs/installation) varían según el sistema operativo.

Hay compilaciones para Windows (x64), macOS (Apple silicon) y Linux (x86-64 y ARM64).

### WinGet

Instala en Windows con [winget](https://learn.microsoft.com/en-us/windows/package-manager/winget/):

```bash
winget install --id mayocream.koharu
```

### Homebrew

Instala en macOS con [Homebrew](https://brew.sh/):

```bash
brew install --cask koharu
```

## Solución de problemas

Los errores de arranque, ejecución, modelos y proveedores se tratan en [Solución de problemas](https://koharu.rs/reference/troubleshooting). La aplicación escribe un archivo de registro con sus mensajes INFO y superiores; su ubicación está en [Formatos y datos](https://koharu.rs/reference/data#logs). Define `RUST_LOG` como `debug` o `trace` para registros detallados en una terminal:

```bash
# macOS / Linux
RUST_LOG=debug koharu
# Windows (PowerShell)
$env:RUST_LOG="debug"; koharu.exe
```

## Desarrollo

Las dependencias de plataforma y los comandos de validación para compilaciones locales están en [Configuración de desarrollo](https://koharu.rs/development/setup).

### Requisitos previos

- [Rust](https://www.rust-lang.org/tools/install) 1.97.1 o posterior (edición Rust 2024)
- [Bun](https://bun.sh/) 1.3.14 o posterior
- [LLVM](https://llvm.org/) 22.1.8 o posterior
- [CMake](https://cmake.org/) y [Ninja](https://ninja-build.org/) en Windows
- [NASM](https://www.nasm.us/) en x86-64

### Instalar dependencias

```bash
bun install
```

### Desarrollo

```bash
bun dev
```

### Compilar

```bash
bun run build
```

El ejecutable se escribe en `target/release`.

## Patrocinio

Si Koharu te resulta útil en tu flujo de trabajo, considera patrocinar el proyecto original.

- [GitHub Sponsors](https://github.com/sponsors/mayocream)
- [Patreon](https://www.patreon.com/mayocream)

![patrocinadores](./.github/sponsorkit/sponsors.svg)

## Colaboradores ❤️

¡Gracias a todos los colaboradores que han ayudado a mejorar Koharu!

<a href="https://github.com/koharu-rs/koharu/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=koharu-rs/koharu" />
</a>

## Licencia

Copyright 2025-2026 Mayo Takanashi y los colaboradores de Koharu.

ComicEditor es un fork de Koharu. Koharu tiene doble licencia bajo la [Licencia MIT](LICENSE-MIT) o la
[Licencia Apache, versión 2.0](LICENSE-APACHE), a tu elección.
