'use strict'

// Panel estrecho de ComicEditor para Photoshop (UXP). Habla con el puente
// local de ComicEditor en 127.0.0.1:7879, lista las páginas del proyecto
// abierto con su estado, abre cada una como el PSD editable que exporta
// ComicEditor, trae a ese PSD los cambios hechos en ComicEditor y envía de
// vuelta los hechos en Photoshop (textos y marcas, estilos y posición de
// cada globo). Guardar el PSD por sí solo no cambia ComicEditor: el envío
// es el botón, y un globo cambiado en los dos lados se elige a mano.

const { entrypoints, storage } = require('uxp')
const photoshop = require('photoshop')

const BASE = 'http://127.0.0.1:7879'
const HEADERS = { 'X-ComicEditor-Plugin': '1' }

const STATUS_LABEL = {
  pending: 'Pendiente',
  untranslated: 'OCR · Sin traducir',
  doubtful: 'Dudoso',
  translated: 'Traducido',
  approved: 'Aprobado',
  protected: 'Protegido',
}

// Categorías de «Cambios por aplicar» y su defecto, como se aprobó en el
// diseño. Textos, posición y estilos ya se aplican al traer y al enviar
// cambios; el resto queda guardado para sus fases.
const CATEGORIES = [
  ['texts', 'Textos y estado', true],
  ['position', 'Posición, tamaño y orden', true],
  ['styles', 'Estilos y perfiles', true],
  ['cleanup', 'Limpieza (solo su capa, nunca el fondo)', true],
  ['background', 'Fondo / restaurada (solo manual, con aviso)', false],
  ['newDeleted', 'Globos nuevos y borrados (borrar pide confirmación)', true],
]

let settings = { token: null, syncOnSave: true, categories: {}, open: null }
let openPageId = null
// Conflictos del último envío, con lo que se envió, para elegir por globo.
let conflicts = []

const $ = (id) => document.getElementById(id)

function say(text) {
  $('message').textContent = text || ''
}

function categoryOn(key) {
  const found = CATEGORIES.find(([name]) => name === key)
  return settings.categories[key] ?? (found ? found[2] : false)
}

// El nombre que la exportación pone a la capa de traducción de un globo:
// su número y las marcas de revisión, como en el PSD.
function layerName(block) {
  let marks = ''
  if (block.approved && block.translation) marks += ' ✓'
  if (block.locked) marks += ' 🔒'
  return `#${block.number || ''}${marks}`
}

// La foto de un globo tal como ComicEditor lo sirve: la base contra la que
// se compara al enviar, para saber qué cambió en cada lado.
function snapshotOf(block) {
  return {
    translation: block.translation || null,
    approved: !!block.approved,
    locked: !!block.locked,
    style: block.style || null,
    frame: block.frame || null,
  }
}

function numberValue(value) {
  if (typeof value === 'number') return value
  if (value && typeof value.value === 'number') return value.value
  if (value && typeof value._value === 'number') return value._value
  return null
}

// Dónde está la capa en el documento, para medir cuánto se movió desde la
// última sincronización.
function boundsOf(layer) {
  try {
    const bounds = layer.bounds
    const left = numberValue(bounds.left)
    const top = numberValue(bounds.top)
    return left === null || top === null ? null : { left, top }
  } catch (_) {
    return null
  }
}

async function loadSettings() {
  try {
    const folder = await storage.localFileSystem.getDataFolder()
    const file = await folder.getEntry('settings.json')
    settings = { ...settings, ...JSON.parse(await file.read()) }
  } catch (_) {
    // Primera vez: sin ajustes guardados todavía.
  }
}

async function saveSettings() {
  try {
    const folder = await storage.localFileSystem.getDataFolder()
    const file = await folder.createFile('settings.json', { overwrite: true })
    await file.write(JSON.stringify(settings))
  } catch (error) {
    say(`No pude guardar los ajustes del panel: ${error.message}`)
  }
}

async function call(path, options = {}) {
  const headers = { ...HEADERS, ...(options.headers || {}) }
  if (settings.token) headers.Authorization = `Bearer ${settings.token}`
  let response
  try {
    response = await fetch(BASE + path, { ...options, headers })
  } catch (_) {
    throw new Error('ComicEditor no responde. Ábrelo y pulsa Actualizar.')
  }
  if (response.status === 401 && path !== '/v1/pair') {
    settings.token = null
    await saveSettings()
    showPairing()
    throw new Error('El emparejamiento ya no vale: pudo revocarse en ComicEditor. Escribe el código nuevo de Opciones → Photoshop.')
  }
  if (!response.ok) {
    let message = `ComicEditor respondió ${response.status}`
    try {
      message = (await response.json()).error || message
    } catch (_) {}
    throw new Error(message)
  }
  return response
}

function showPairing() {
  $('pairSection').classList.remove('hidden')
  $('pagesSection').classList.add('hidden')
}

function showPages() {
  $('pairSection').classList.add('hidden')
  $('pagesSection').classList.remove('hidden')
}

async function pair() {
  const code = $('code').value.trim()
  if (!/^\d{6}$/.test(code)) {
    say('El código son 6 dígitos, como se ve en Opciones → Photoshop.')
    return
  }
  try {
    const response = await call('/v1/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    })
    settings.token = (await response.json()).token
    await saveSettings()
    $('code').value = ''
    say('Panel emparejado.')
    await refresh()
  } catch (error) {
    say(error.message)
  }
}

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

async function thumbnail(page, img) {
  try {
    const response = await call(`/v1/pages/${page.id}/thumbnail`)
    const blob = await response.blob()
    img.src = URL.createObjectURL(blob)
  } catch (_) {
    img.remove()
  }
}

function renderPages(pages) {
  const list = $('pages')
  list.textContent = ''
  if (!pages.length) {
    list.appendChild(el('p', 'muted small', 'El proyecto no tiene páginas todavía.'))
    return
  }
  for (const page of pages) {
    const row = el('button', 'page' + (page.id === openPageId ? ' open' : ''))
    row.type = 'button'
    const img = document.createElement('img')
    img.alt = ''
    row.appendChild(img)
    const grow = el('span', 'grow')
    grow.appendChild(el('div', '', `${page.number}. ${page.name || 'Página ' + page.number}`))
    grow.appendChild(
      el(
        'div',
        'muted small',
        `${STATUS_LABEL[page.status] || page.status} · ${page.translated}/${page.texts} traducidos · ${page.width}×${page.height}`,
      ),
    )
    row.appendChild(grow)
    row.appendChild(el('span', `status ${page.status}`))
    row.addEventListener('click', () => openPage(page))
    list.appendChild(row)
    thumbnail(page, img)
  }
}

function renderBlocks(blocks) {
  const list = $('blocks')
  list.textContent = ''
  if (!blocks.length) {
    list.appendChild(el('p', 'muted small', 'Esta página no tiene globos detectados.'))
    return
  }
  for (const block of blocks) {
    const row = el('div', 'block')
    row.appendChild(el('span', 'num', block.number || '·'))
    row.appendChild(el('span', `status ${block.status}`))
    const text = (block.translation || block.source || '').trim()
    row.appendChild(el('span', '', ` ${STATUS_LABEL[block.status] || block.status} — ${text}`))
    list.appendChild(row)
  }
}

function renderProfiles(profiles) {
  if (!profiles || !profiles.length) return
  const list = $('profiles')
  list.textContent = ''
  for (const profile of profiles) {
    list.appendChild(el('p', 'small', profile.name))
  }
}

async function refresh() {
  try {
    const health = await (await call('/v1/health')).json()
    $('connDot').className = 'dot ok'
    if (!settings.token) {
      $('projectName').textContent = health.projectOpen
        ? 'ComicEditor conectado, con un proyecto abierto'
        : 'ComicEditor conectado, sin proyecto abierto'
      showPairing()
      return
    }
    const data = await (await call('/v1/project')).json()
    $('projectName').textContent = `Proyecto: ${data.project.name}`
    showPages()
    renderPages(data.pages)
    renderProfiles(data.profiles)
    say('')
  } catch (error) {
    $('connDot').className = 'dot bad'
    if (!settings.token) showPairing()
    say(error.message)
  }
}

// Abre la página en Photoshop como PSD editable: el puente lo genera igual
// que la exportación, el panel lo guarda en su carpeta temporal y lo abre.
async function openPage(page) {
  say(`Generando el PSD de la página ${page.number}…`)
  try {
    const detail = await (await call(`/v1/pages/${page.id}`)).json()
    renderBlocks(detail.blocks)
    const response = await call(`/v1/pages/${page.id}/psd`)
    const bytes = await response.arrayBuffer()
    const folder = await storage.localFileSystem.getTemporaryFolder()
    const name = `comiceditor-pagina-${String(page.number).padStart(3, '0')}.psd`
    const file = await folder.createFile(name, { overwrite: true })
    await file.write(bytes, { format: storage.formats.binary })
    const placed = {}
    await photoshop.core.executeAsModal(
      async () => {
        await photoshop.app.open(file)
        const layers = textLayers(photoshop.app.activeDocument.layers)
        const taken = new Set()
        for (const block of detail.blocks) {
          const layer = findLayer(block, layers, taken, layerName(block))
          if (layer) {
            taken.add(layer)
            placed[block.id] = boundsOf(layer)
          }
        }
      },
      { commandName: 'Abrir página de ComicEditor' },
    )
    openPageId = page.id
    conflicts = []
    renderConflicts()
    // El emparejamiento globo → capa tal como quedó en el PSD, por id
    // estable: si en ComicEditor se reordena y cambia el número, traer
    // cambios sigue encontrando cada capa y la renombra al número nuevo.
    // La foto de cada globo es la base del envío: contra ella se sabe qué
    // cambió en Photoshop y qué cambió en ComicEditor desde entonces.
    settings.open = {
      pageId: page.id,
      document: name,
      layers: Object.fromEntries(
        detail.blocks.map((block) => [
          block.id,
          {
            name: layerName(block),
            number: block.number || null,
            frame: block.frame || null,
            base: snapshotOf(block),
            bounds: placed[block.id] || null,
          },
        ]),
      ),
    }
    await saveSettings()
    say(
      `Página ${page.number} abierta. «Traer cambios» aplica aquí lo de ComicEditor y «Enviar cambios» manda a ComicEditor lo que edites en Photoshop.`,
    )
    await refresh()
    renderBlocks(detail.blocks)
  } catch (error) {
    say(error.message)
  }
}

// Todas las capas de texto del documento, carpetas adentro.
function textLayers(layers, found = []) {
  for (const layer of layers) {
    if (layer.layers && layer.layers.length) textLayers(layer.layers, found)
    else if (layer.textItem) found.push(layer)
  }
  return found
}

// La capa de traducción de un globo: por el nombre guardado al sincronizar
// y, si no está (globo nuevo, PSD reabierto o marcas ✓/🔒 cambiadas), por
// su número actual, sin la capa oculta del original («#2 · …»).
function findLayer(block, layers, taken, knownName) {
  let layer = knownName
    ? layers.find((held) => held.name === knownName && !taken.has(held))
    : null
  if (!layer && block.number) {
    const prefix = `#${block.number}`
    const matches = layers.filter(
      (held) =>
        !taken.has(held) &&
        (held.name === prefix || held.name.startsWith(`${prefix} `)) &&
        !held.name.includes('·'),
    )
    if (matches.length === 1) layer = matches[0]
  }
  return layer || null
}

// El peso que el nombre de la cara instalada declara, como ComicEditor lo
// guarda; sin nombre claro, el regular.
function weightOf(face) {
  const name = `${face || ''}`.toLowerCase()
  if (/thin|hairline/.test(name)) return 100
  if (/extralight|ultralight/.test(name)) return 200
  if (/light/.test(name)) return 300
  if (/medium/.test(name)) return 500
  if (/semibold|demibold/.test(name)) return 600
  if (/extrabold|ultrabold/.test(name)) return 800
  if (/black|heavy/.test(name)) return 900
  if (/bold/.test(name)) return 700
  return 400
}

// El estilo base de una capa de texto, en la misma forma que el puente
// sirve, para enviarlo de vuelta. Lo que Photoshop no deja leer va vacío y
// el puente no lo toca.
function readStyle(layer) {
  try {
    const chars = layer.textItem.characterStyle
    const fonts = Array.from(photoshop.app.fonts || [])
    const font = fonts.find((held) => held.postScriptName === chars.font)
    const size = numberValue(chars.size)
    const leading = chars.autoLeading ? null : numberValue(chars.leading)
    let fill = null
    try {
      const rgb = chars.color.rgb
      fill = [rgb.red, rgb.green, rgb.blue].map((part) =>
        Math.max(0, Math.min(255, Math.round(numberValue(part) || 0))),
      )
    } catch (_) {}
    const justification = photoshop.constants.Justification
    const align = {
      [justification.LEFT]: 'start',
      [justification.CENTER]: 'center',
      [justification.RIGHT]: 'end',
      [justification.FULLYJUSTIFIED]: 'justify',
      [justification.LEFTJUSTIFIED]: 'justify',
      [justification.CENTERJUSTIFIED]: 'justify',
      [justification.RIGHTJUSTIFIED]: 'justify',
    }[layer.textItem.paragraphStyle.justification]
    return {
      family: font ? font.family : null,
      font: chars.font || null,
      weight: font ? weightOf(font.style) : null,
      italic: font ? /italic|oblique/i.test(font.style || '') : null,
      size,
      fill,
      tracking: numberValue(chars.tracking),
      align: align || null,
      lineHeight: leading && size ? leading / size : null,
      direction: null,
    }
  } catch (_) {
    return null
  }
}

// La cara instalada que corresponde a la familia (y peso/cursiva) que trae
// ComicEditor; Photoshop pide el nombre PostScript. Sin cara, no se toca.
function findFont(style) {
  if (!style || !style.family) return null
  const fonts = Array.from(photoshop.app.fonts || [])
  const exact = fonts.find((font) => font.postScriptName === style.family)
  if (exact) return exact.postScriptName
  const family = fonts.filter(
    (font) => font.family && font.family.toLowerCase() === style.family.toLowerCase(),
  )
  if (!family.length) return null
  const wantsBold = (style.weight || 400) >= 600
  const scored = family
    .map((font) => {
      const face = `${font.style || ''}`.toLowerCase()
      let score = 0
      if (wantsBold === /bold|black|heavy|semibold/.test(face)) score += 2
      if (!!style.italic === /italic|oblique/.test(face)) score += 1
      if (/regular|normal|book/.test(face) && !wantsBold && !style.italic) score += 1
      return [score, font]
    })
    .sort((a, b) => b[0] - a[0])
  return scored[0][1].postScriptName
}

function applyStyle(layer, style, report) {
  if (!style) return
  const chars = layer.textItem.characterStyle
  const font = findFont(style)
  if (style.family && font) chars.font = font
  else if (style.family) report.fonts.push(style.family)
  if (style.size) chars.size = style.size
  if (style.tracking !== null && style.tracking !== undefined) chars.tracking = style.tracking
  if (style.size && style.lineHeight) chars.leading = style.size * style.lineHeight
  if (style.fill) {
    const SolidColor = photoshop.app.SolidColor
    const color = new SolidColor()
    color.rgb.red = style.fill[0]
    color.rgb.green = style.fill[1]
    color.rgb.blue = style.fill[2]
    chars.color = color
  }
  if (style.align && style.direction !== 'vertical') {
    const justification = photoshop.constants.Justification
    const map = {
      start: justification.LEFT,
      center: justification.CENTER,
      end: justification.RIGHT,
      justify: justification.FULLYJUSTIFIED,
    }
    if (map[style.align]) layer.textItem.paragraphStyle.justification = map[style.align]
  }
}

// Trae al PSD abierto los cambios de ComicEditor en la página abierta,
// según las casillas: textos y estado, estilos y posición. La limpieza y
// el fondo no se tocan en esta fase, y un globo nuevo o borrado se avisa
// sin crear ni borrar capas todavía. Con `onlyId` trae solo ese globo,
// como al elegir ComicEditor en un conflicto.
async function bringChanges(onlyId = null) {
  const open = settings.open
  if (!open || !open.pageId) {
    say('Abre primero una página desde el panel; así sé qué capa es cada globo.')
    return false
  }
  // Elegir ComicEditor en un conflicto trae ese globo entero, aunque una
  // casilla esté apagada: si no, la foto se pondría al día sin aplicar y el
  // siguiente envío mandaría la versión de Photoshop sin conflicto.
  const wanted = (key) => !!onlyId || categoryOn(key)
  try {
    const detail = await (await call(`/v1/pages/${open.pageId}`)).json()
    const report = { updated: 0, missing: 0, fonts: [], errors: [] }
    await photoshop.core.executeAsModal(
      async () => {
        const doc = photoshop.app.activeDocument
        if (!doc) throw new Error('No hay ningún documento abierto en Photoshop.')
        const layers = textLayers(doc.layers)
        const taken = new Set()
        for (const block of detail.blocks) {
          if (onlyId && block.id !== onlyId) continue
          const known = open.layers[block.id]
          const layer = findLayer(block, layers, taken, known && known.name)
          if (!layer) {
            report.missing += 1
            continue
          }
          taken.add(layer)
          try {
            if (wanted('texts')) {
              if (block.translation && block.translation.trim()) {
                layer.textItem.contents = block.translation.replace(/\n/g, '\r')
                layer.visible = true
              } else {
                layer.visible = false
              }
              layer.name = layerName(block)
            }
            if (wanted('styles')) applyStyle(layer, block.style, report)
            if (wanted('position') && known && known.frame && block.frame) {
              const dx = block.frame.x - known.frame.x
              const dy = block.frame.y - known.frame.y
              if (dx || dy) layer.translate(dx, dy)
            }
            // La foto queda al día: lo traído es la nueva base del envío.
            open.layers[block.id] = {
              name: layer.name,
              number: block.number || null,
              frame: block.frame || null,
              base: snapshotOf(block),
              bounds: boundsOf(layer),
            }
            report.updated += 1
          } catch (error) {
            report.errors.push(`#${block.number}: ${error.message}`)
          }
        }
      },
      { commandName: 'Traer cambios de ComicEditor' },
    )
    await saveSettings()
    renderBlocks(detail.blocks)
    let message = `Cambios traídos: ${report.updated} globo(s) actualizado(s).`
    if (report.missing)
      message += ` ${report.missing} sin capa en el PSD (nuevo o renombrado): no se creó ni borró nada.`
    if (report.fonts.length)
      message += ` Fuente no instalada en Photoshop, sin cambiar: ${[...new Set(report.fonts)].join(', ')}.`
    if (report.errors.length) message += ` Errores: ${report.errors.join('; ')}`
    say(message)
    return report.updated > 0
  } catch (error) {
    say(error.message)
    return false
  }
}

const CATEGORY_LABEL = {
  texts: 'textos y estado',
  styles: 'estilos',
  position: 'posición',
}

// Envía a ComicEditor lo cambiado en Photoshop en la página abierta, según
// las casillas: el texto y las marcas ✓/🔒 del nombre de cada capa, su
// estilo base y cuánto se movió. Cada globo va con la foto de la última
// sincronización, así el puente distingue qué cambió en cada lado: lo que
// cambió solo aquí entra en un paso deshacible, y lo que cambió en los dos
// lados vuelve como conflicto para elegir por globo. Una capa borrada o
// nueva no se envía todavía; se avisa y no se toca nada.
async function sendChanges(forceBlock = null) {
  const open = settings.open
  if (!open || !open.pageId) {
    say('Abre primero una página desde el panel; así sé qué capa es cada globo.')
    return
  }
  const known = Object.entries(open.layers || {}).filter(([, held]) => held.base)
  if (!known.length) {
    say('Esta página se abrió antes de poder enviar. Ábrela de nuevo desde el panel, o trae cambios primero, y ya podrás enviar.')
    return
  }
  try {
    const report = { missing: 0, extra: 0, positionHeld: 0, errors: [] }
    const blocks = []
    await photoshop.core.executeAsModal(
      async () => {
        const doc = photoshop.app.activeDocument
        if (!doc) throw new Error('No hay ningún documento abierto en Photoshop.')
        const layers = textLayers(doc.layers)
        const taken = new Set()
        for (const [id, held] of known) {
          if (forceBlock && id !== forceBlock.id) continue
          const layer = findLayer(
            { number: held.number },
            layers,
            taken,
            held.name,
          )
          if (!layer) {
            report.missing += 1
            continue
          }
          taken.add(layer)
          try {
            const bounds = boundsOf(layer)
            const translation = layer.textItem.contents.replace(/\r\n?/g, '\n')
            const style = readStyle(layer)
            // Los límites de una capa de texto se mueven también al
            // reescribir o reestilar (un texto centrado crece hacia los
            // lados), así que la posición solo se mide cuando texto y
            // estilo quedaron como estaban; si no, se avisa y no se manda
            // un movimiento inventado.
            const baseStyle = held.base.style || {}
            const reflowed =
              translation.trim() !== (held.base.translation || '').trim() ||
              (style &&
                ((style.size &&
                  baseStyle.size &&
                  Math.abs(style.size - baseStyle.size) > 0.5) ||
                  (style.family &&
                    baseStyle.family &&
                    style.family.toLowerCase() !== baseStyle.family.toLowerCase())))
            let moveBy =
              bounds && held.bounds
                ? {
                    dx: bounds.left - held.bounds.left,
                    dy: bounds.top - held.bounds.top,
                  }
                : null
            if (reflowed && moveBy && (Math.abs(moveBy.dx) > 0.5 || Math.abs(moveBy.dy) > 0.5)) {
              report.positionHeld += 1
              moveBy = null
            }
            blocks.push({
              id,
              base: held.base,
              current: {
                translation,
                approved: layer.name.includes('✓'),
                locked: layer.name.includes('🔒'),
                style,
                moveBy,
              },
              force: !!forceBlock,
            })
          } catch (error) {
            report.errors.push(`#${held.number || '?'}: ${error.message}`)
          }
        }
        if (!forceBlock) {
          report.extra = layers.filter(
            (layer) => !taken.has(layer) && !layer.name.includes('·'),
          ).length
        }
      },
      { commandName: 'Enviar cambios a ComicEditor' },
    )
    if (!blocks.length) {
      say('No encontré las capas de la página en el documento abierto. Abre la página desde el panel.')
      return
    }
    const result = await (
      await call(`/v1/pages/${open.pageId}/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          categories: {
            texts: categoryOn('texts'),
            styles: categoryOn('styles'),
            position: categoryOn('position'),
          },
          blocks,
        }),
      })
    ).json()

    // La foto se pone al día en lo que entró o ya coincidía, y la capa se
    // renombra a las marcas que quedaron en ComicEditor (un texto reescrito
    // pierde el ✓). Lo que está en conflicto conserva su foto para elegir.
    const settled = new Set([...(result.applied || []), ...(result.unchanged || [])])
    const detail = await (await call(`/v1/pages/${open.pageId}`)).json()
    await photoshop.core.executeAsModal(
      async () => {
        const doc = photoshop.app.activeDocument
        if (!doc) return
        const layers = textLayers(doc.layers)
        const taken = new Set()
        for (const block of detail.blocks) {
          if (!settled.has(block.id)) continue
          const held = open.layers[block.id]
          const layer = findLayer(block, layers, taken, held && held.name)
          if (!layer) continue
          taken.add(layer)
          layer.name = layerName(block)
          open.layers[block.id] = {
            name: layer.name,
            number: block.number || null,
            frame: block.frame || null,
            base: snapshotOf(block),
            bounds: boundsOf(layer),
          }
        }
      },
      { commandName: 'Enviar cambios a ComicEditor' },
    )
    await saveSettings()
    renderBlocks(detail.blocks)

    if (forceBlock) {
      conflicts = conflicts.filter((held) => held.id !== forceBlock.id)
    } else {
      conflicts = result.conflicts || []
    }
    renderConflicts()

    let message = `Cambios enviados: ${(result.applied || []).length} globo(s) actualizado(s) en ComicEditor.`
    if (conflicts.length)
      message += ` ${conflicts.length} en conflicto: elige abajo qué versión queda en cada uno.`
    if (report.missing)
      message += ` ${report.missing} capa(s) no están en el PSD: no se borró nada en ComicEditor.`
    if (report.extra)
      message += ` ${report.extra} capa(s) de texto nueva(s) no se envían todavía.`
    if (report.positionHeld)
      message += ` La posición de ${report.positionHeld} globo(s) editado(s) no se envió, porque al reescribir no se distingue mover de crecer: ajústala en ComicEditor.`
    if (report.errors.length) message += ` Errores: ${report.errors.join('; ')}`
    say(message)
  } catch (error) {
    say(error.message)
  }
}

// Los conflictos del último envío, cada uno con su elección. Un globo
// bloqueado en ComicEditor no se puede pisar desde aquí: solo cabe traer
// su versión o desbloquearlo allí.
function renderConflicts() {
  const section = $('conflictsSection')
  const list = $('conflicts')
  if (!section || !list) return
  list.textContent = ''
  section.classList.toggle('hidden', !conflicts.length)
  for (const conflict of conflicts) {
    const row = el('div', 'block')
    const what = (conflict.categories || [])
      .map((name) => CATEGORY_LABEL[name] || name)
      .join(', ')
    row.appendChild(
      el(
        'div',
        '',
        `#${conflict.number || '?'} — ${what}${conflict.locked ? ' · bloqueado en ComicEditor' : ''}`,
      ),
    )
    row.appendChild(
      el('div', 'muted small', `Photoshop: ${(conflict.photoshop.translation || '').trim() || '(sin texto)'}`),
    )
    row.appendChild(
      el('div', 'muted small', `ComicEditor: ${(conflict.comicEditor.translation || '').trim() || '(sin texto)'}`),
    )
    const buttons = el('div', 'row')
    if (!conflict.locked) {
      const usePhotoshop = el('button', '', 'Usar Photoshop')
      usePhotoshop.type = 'button'
      usePhotoshop.addEventListener('click', () => sendChanges(conflict))
      buttons.appendChild(usePhotoshop)
    }
    const useComicEditor = el('button', '', 'Usar ComicEditor')
    useComicEditor.type = 'button'
    useComicEditor.addEventListener('click', async () => {
      if (await bringChanges(conflict.id)) {
        conflicts = conflicts.filter((held) => held.id !== conflict.id)
        renderConflicts()
      }
    })
    buttons.appendChild(useComicEditor)
    row.appendChild(buttons)
    list.appendChild(row)
  }
}

function renderCategories() {
  const list = $('categories')
  list.textContent = ''
  for (const [key, label, fallback] of CATEGORIES) {
    const row = el('label', 'check')
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.checked = settings.categories[key] ?? fallback
    box.addEventListener('change', async () => {
      settings.categories[key] = box.checked
      await saveSettings()
    })
    row.appendChild(box)
    row.appendChild(el('span', '', label))
    list.appendChild(row)
  }
  const sync = $('syncOnSave')
  sync.checked = settings.syncOnSave !== false
  sync.addEventListener('change', async () => {
    settings.syncOnSave = sync.checked
    await saveSettings()
  })
}

entrypoints.setup({
  panels: {
    comiceditorPanel: {
      create() {
        $('pair').addEventListener('click', pair)
        $('refresh').addEventListener('click', refresh)
        $('bring').addEventListener('click', () => bringChanges())
        $('send').addEventListener('click', () => sendChanges())
        loadSettings().then(() => {
          if (settings.open) openPageId = settings.open.pageId
          renderCategories()
          refresh()
        })
      },
    },
  },
})
