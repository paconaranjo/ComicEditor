# Panel de ComicEditor para Photoshop (UXP)

Panel estrecho acoplable dentro de Photoshop. Lista las páginas del proyecto
abierto en ComicEditor con su miniatura y estado, muestra los globos de la
página abierta con su número `2.1.1` y estado, abre cada página como el PSD
editable que exporta ComicEditor y, con **Traer cambios de ComicEditor**,
aplica a ese PSD los textos, estilos y posición cambiados en ComicEditor
según las casillas de «Cambios por aplicar». Guardar ese PSD en Photoshop
todavía no cambia nada en ComicEditor; enviar cambios y sincronizar al guardar
llega en fases siguientes.

## Cómo se conectan

- ComicEditor abre un puente local solo en `127.0.0.1:7879`. Nada sale a la nube.
- La primera vez, el panel pide el código de 6 dígitos que se ve en ComicEditor
  en **Opciones → Photoshop**. Al emparejar, el panel guarda un token de sesión;
  el código cambia y no sirve para otro panel.
- Cada arranque de ComicEditor pide emparejar de nuevo.
- Cada página y globo se empareja por su identificador estable, no por su
  número: reordenar viñetas o globos solo cambia el número visible.

## Probarlo en Photoshop

1. Abre ComicEditor con un proyecto y deja Photoshop abierto.
2. Abre **UXP Developer Tool**, pulsa **Add Plugin** y elige el
   `manifest.json` de esta carpeta (`photoshop-uxp/`).
3. Pulsa **Load** en el plugin: aparece el panel **ComicEditor** en Photoshop
   (si no se ve, búscalo en el menú Ventana → Plugins).
4. En ComicEditor, Opciones → Photoshop, copia el código de 6 dígitos y
   escríbelo en el panel. Pulsa **Emparejar**.
5. Deben salir las páginas del proyecto con miniatura y estado. Pulsa una
   página: se abre en Photoshop como PSD editable y el panel lista sus globos.
6. Comprueba en Photoshop que el PSD trae las carpetas numeradas `#2.1.1`, la
   limpieza enmascarada, el original oculto y la traducción editable.
7. Cambia en ComicEditor el texto, el tamaño o la posición de un globo y, en
   el panel, pulsa **Traer cambios de ComicEditor**: su capa de traducción debe
   actualizarse en el PSD abierto, sin tocar la limpieza ni el fondo. Si
   reordenaste globos, la capa se renombra al número nuevo.

Para distribuirlo se empaquetará como `.ccx` junto a la release; por ahora se
carga con UXP Developer Tool.

## Notas

- En Windows, Photoshop permite el `http://127.0.0.1` local que usa el puente.
  En macOS, Photoshop restringe HTTP; ahí hará falta otra vía antes de
  anunciarlo para Mac.
- Al traer cambios se aplican textos y estado, estilos y posición, cada uno
  si su casilla está marcada. La posición mueve la capa lo que se movió el
  marco en ComicEditor desde que se abrió la página, así que abre la página
  desde el panel antes de traer cambios; con un PSD reabierto a mano se
  empareja por el número actual y la posición no se mueve.
- Un globo nuevo en ComicEditor o una capa renombrada en Photoshop se avisa
  («sin capa en el PSD») sin crear ni borrar capas todavía. Si la fuente del
  globo no está instalada en Photoshop, se avisa y esa capa conserva su
  fuente; el resto del estilo sí se aplica.
- Limpieza, fondo, globos nuevos/borrados y «Sincronizar automáticamente al
  guardar» guardan tus casillas para sus fases. El fondo nunca entrará en
  automático y los conflictos se elegirán a mano, como se aprobó en el diseño.
- Los perfiles de estilo compartidos (Globos, Narración, Robot…) se definirán
  en ComicEditor y se aplicarán desde el panel; la sección sale vacía hasta
  que existan como datos del proyecto.
