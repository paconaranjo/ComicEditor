'use strict'

// Panel estrecho de ComicEditor para Photoshop (UXP). Habla con el puente
// local de ComicEditor en 127.0.0.1:7879, lista las páginas del proyecto
// abierto con su estado, abre cada una como el PSD editable que exporta
// ComicEditor y trae a ese PSD los cambios hechos en ComicEditor (textos,
// estilos y posición de cada globo). Nada se escribe de vuelta todavía:
// guardar el PSD en Photoshop no cambia ComicEditor.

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
// diseño. Textos, posición y estilos ya se aplican al traer cambios; el
// resto queda guardado para sus fases.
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
    throw new Error('El emparejamiento caducó. Escribe el código nuevo de ComicEditor.')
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
    await photoshop.core.executeAsModal(
      async () => {
        await photoshop.app.open(file)
      },
      { commandName: 'Abrir página de ComicEditor' },
    )
    openPageId = page.id
    // El emparejamiento globo → capa tal como quedó en el PSD, por id
    // estable: si en ComicEditor se reordena y cambia el número, traer
    // cambios sigue encontrando cada capa y la renombra al número nuevo.
    settings.open = {
      pageId: page.id,
      document: name,
      layers: Object.fromEntries(
        detail.blocks.map((block) => [
          block.id,
          { name: layerName(block), frame: block.frame || null },
        ]),
      ),
    }
    await saveSettings()
    say(
      `Página ${page.number} abierta. Si cambias algo en ComicEditor, pulsa «Traer cambios». Guardar aquí no cambia ComicEditor todavía.`,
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
// sin crear ni borrar capas todavía.
async function bringChanges() {
  const open = settings.open
  if (!open || !open.pageId) {
    say('Abre primero una página desde el panel; así sé qué capa es cada globo.')
    return
  }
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
          const known = open.layers[block.id]
          let layer = known
            ? layers.find((held) => held.name === known.name && !taken.has(held))
            : null
          if (!layer) {
            // Sin emparejamiento guardado (globo nuevo o PSD reabierto): por
            // el número actual, sin la capa oculta del original («#2 · …»).
            const prefix = `#${block.number}`
            const matches = layers.filter(
              (held) =>
                !taken.has(held) &&
                (held.name === prefix || held.name.startsWith(`${prefix} `)) &&
                !held.name.includes('·'),
            )
            if (matches.length === 1) layer = matches[0]
          }
          if (!layer) {
            report.missing += 1
            continue
          }
          taken.add(layer)
          try {
            if (categoryOn('texts')) {
              if (block.translation && block.translation.trim()) {
                layer.textItem.contents = block.translation.replace(/\n/g, '\r')
                layer.visible = true
              } else {
                layer.visible = false
              }
              layer.name = layerName(block)
            }
            if (categoryOn('styles')) applyStyle(layer, block.style, report)
            if (categoryOn('position') && known && known.frame && block.frame) {
              const dx = block.frame.x - known.frame.x
              const dy = block.frame.y - known.frame.y
              if (dx || dy) layer.translate(dx, dy)
            }
            open.layers[block.id] = { name: layer.name, frame: block.frame || null }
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
  } catch (error) {
    say(error.message)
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
        $('bring').addEventListener('click', bringChanges)
        loadSettings().then(() => {
          if (settings.open) openPageId = settings.open.pageId
          renderCategories()
          refresh()
        })
      },
    },
  },
})
