'use strict'

// Panel estrecho de ComicEditor para Photoshop (UXP), fase 1: solo lectura.
// Habla con el puente local de ComicEditor en 127.0.0.1:7879, lista las
// páginas del proyecto abierto con su estado y abre cada una como el PSD
// editable que exporta ComicEditor. Nada se escribe de vuelta todavía.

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
// diseño. Se guardan en el panel para la fase de sincronización.
const CATEGORIES = [
  ['texts', 'Textos y estado', true],
  ['position', 'Posición, tamaño y orden', true],
  ['styles', 'Estilos y perfiles', true],
  ['cleanup', 'Limpieza (solo su capa, nunca el fondo)', true],
  ['background', 'Fondo / restaurada (solo manual, con aviso)', false],
  ['newDeleted', 'Globos nuevos y borrados (borrar pide confirmación)', true],
]

let settings = { token: null, syncOnSave: true, categories: {} }
let openPageId = null

const $ = (id) => document.getElementById(id)

function say(text) {
  $('message').textContent = text || ''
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
    say(`Página ${page.number} abierta. Guardarla aquí no cambia ComicEditor todavía.`)
    await refresh()
    renderBlocks(detail.blocks)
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
        loadSettings().then(() => {
          renderCategories()
          refresh()
        })
      },
    },
  },
})
