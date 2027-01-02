import type { CorrectionRule, LayerId, PageId } from '@koharu/ipc/protocol'

/** Find and fix across a page's or a project's texts: literal search in the
 * OCR source, the translation, or both, with a preview of every change
 * before it is applied, the persistent correction rules that apply
 * themselves after OCR and translation, and a spelling pass that suggests
 * and never corrects on its own. */

/** Which box of a block a text sits in. A free text layer counts as
 * translation: it is lettering, as a block's translation is. */
export type SearchField = 'source' | 'translation'

/** One text the search reads, with where it sits: its page, and its
 * simple number there, as the Story panel badges it. */
export interface SearchEntry {
  page: PageId
  pageNumber: number
  label: string
  layer: LayerId
  field: SearchField
  text: string
  approved: boolean
  locked: boolean
}

export interface SearchOptions {
  fields: 'both' | SearchField
  wholeWord: boolean
  caseSensitive: boolean
  skipApproved: boolean
}

/** One text holding the query, and what replacing in it gives. */
export interface SearchMatch {
  entry: SearchEntry
  count: number
  replaced: string
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The replacement as the match is cased: an all-capitals match, as comic
 * lettering shouts, takes an all-capitals replacement, and a capitalized
 * one a capitalized replacement, unless the replacement is already cased
 * that way. */
function cased(match: string, replacement: string): string {
  if (!replacement) return replacement
  const letters = match.replace(/[^\p{L}]/gu, '')
  if (letters.length > 1 && letters === letters.toLocaleUpperCase()) {
    return replacement.toLocaleUpperCase()
  }
  if (/^\p{Lu}/u.test(match) && /^\p{Ll}/u.test(replacement)) {
    return replacement.charAt(0).toLocaleUpperCase() + replacement.slice(1)
  }
  return replacement
}

/** `text` with every literal `query` replaced, whole words only when asked,
 * and how many there were. One pass: what a replacement writes is not
 * searched again, so a rule cannot loop on its own output. */
export function replaceOccurrences(
  text: string,
  query: string,
  replacement: string,
  options: Pick<SearchOptions, 'wholeWord' | 'caseSensitive'>,
): { text: string; count: number } {
  if (!query) return { text, count: 0 }
  const body = escapeRegExp(query)
  const pattern = options.wholeWord ? `(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])` : body
  const found = new RegExp(pattern, options.caseSensitive ? 'gu' : 'giu')
  let count = 0
  const replaced = text.replace(found, (match) => {
    count += 1
    return cased(match, replacement)
  })
  return { text: replaced, count }
}

/** The entries the query is found in, in the order given, each with its
 * replacement preview. Locked texts never match, nor approved ones while
 * `skipApproved` holds: a settled text is not rewritten under its reviewer. */
export function findMatches(
  entries: SearchEntry[],
  query: string,
  replacement: string,
  options: SearchOptions,
): SearchMatch[] {
  if (!query.trim()) return []
  const matches: SearchMatch[] = []
  for (const entry of entries) {
    if (entry.locked) continue
    if (options.skipApproved && entry.approved) continue
    if (options.fields !== 'both' && entry.field !== options.fields) continue
    const { text, count } = replaceOccurrences(entry.text, query, replacement, options)
    if (count > 0) matches.push({ entry, count, replaced: text })
  }
  return matches
}

/** A correction rule as the panel edits it: every field held, where the
 * stored rule leaves its defaults out. */
export interface CorrectionRow {
  find: string
  replace: string
  field: CorrectionRule['field']
  enabled: boolean
  wholeWord: boolean
  caseSensitive: boolean
}

export function correctionRows(rules: CorrectionRule[] | undefined): CorrectionRow[] {
  return (rules ?? []).map((rule) => ({
    find: rule.find,
    replace: rule.replace,
    field: rule.field ?? 'both',
    enabled: rule.enabled ?? true,
    wholeWord: rule.wholeWord ?? true,
    caseSensitive: rule.caseSensitive ?? false,
  }))
}

/** The rules worth storing: a find that says something, not itself, and no
 * exact repeat of an earlier rule. A pair that undoes itself (A→B, B→A)
 * still cannot loop — each rule runs once, in order — it only cancels out,
 * which the list shows as written. */
export function cleanCorrections(rows: CorrectionRow[]): CorrectionRule[] {
  const seen = new Set<string>()
  const rules: CorrectionRule[] = []
  for (const row of rows) {
    const find = row.find.trim()
    if (!find) continue
    if (find.toLocaleLowerCase() === row.replace.trim().toLocaleLowerCase()) continue
    const key = [find, row.replace, row.field, row.wholeWord, row.caseSensitive]
      .join('\u0000')
      .toLocaleLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    rules.push({
      find,
      replace: row.replace,
      field: row.field,
      enabled: row.enabled,
      wholeWord: row.wholeWord,
      caseSensitive: row.caseSensitive,
    })
  }
  return rules
}

/** `text` with every enabled rule for `field` applied once, in list order,
 * as the scene applies them after OCR and translation. One pass per rule
 * and no return to the top: a rule whose replacement holds its own find,
 * or two rules feeding each other, finish instead of looping. */
export function applyCorrections(
  text: string,
  rules: CorrectionRule[] | undefined,
  field: SearchField,
): string {
  let corrected = text
  for (const rule of rules ?? []) {
    if (rule.enabled === false) continue
    if ((rule.field ?? 'both') !== 'both' && rule.field !== field) continue
    corrected = replaceOccurrences(corrected, rule.find, rule.replace, {
      wholeWord: rule.wholeWord ?? true,
      caseSensitive: rule.caseSensitive ?? false,
    }).text
  }
  return corrected
}

/** The rules as JSON, for carrying a series' corrections to its next
 * chapter, as the glossary and the memory travel. */
export function correctionsJson(rules: CorrectionRule[]): string {
  return JSON.stringify(rules, null, 2)
}

/** Rules read back: the JSON export, or one rule a line as
 * `find<TAB>replace`, `find => replace`, with an optional leading
 * `source:`/`translation:`/`both:` naming the box. A line that doesn't
 * parse is left out rather than guessed at. */
export function parseCorrections(text: string): CorrectionRule[] {
  const trimmed = text.trim()
  if (trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (!Array.isArray(parsed)) return []
      return cleanCorrections(
        parsed.flatMap((item) => {
          if (!item || typeof item !== 'object') return []
          const rule = item as Partial<CorrectionRow>
          if (typeof rule.find !== 'string' || typeof rule.replace !== 'string') return []
          return [
            {
              find: rule.find,
              replace: rule.replace,
              field: rule.field === 'source' || rule.field === 'translation' ? rule.field : 'both',
              enabled: rule.enabled ?? true,
              wholeWord: rule.wholeWord ?? true,
              caseSensitive: rule.caseSensitive ?? false,
            },
          ]
        }),
      )
    } catch {
      return []
    }
  }
  const rows: CorrectionRow[] = []
  for (const line of trimmed.split(/\r?\n/)) {
    const match = line.match(/^(?:(source|translation|both):\s*)?(.+?)(?:\t|\s*=>\s*)(.*)$/)
    if (!match) continue
    rows.push({
      find: match[2]!.trim(),
      replace: match[3]!.trim(),
      field: (match[1] as CorrectionRow['field'] | undefined) ?? 'both',
      enabled: true,
      wholeWord: true,
      caseSensitive: false,
    })
  }
  return cleanCorrections(rows)
}

/** The languages spelling knows. Adding one is adding its core vocabulary
 * here and naming it in the panel's selector; nothing else changes. The
 * core is the common words of dialogue, not a full dictionary: a word is
 * only questioned when a known word sits a typo away from it, so names and
 * coinages a dictionary would flag pass in silence, and the project's own
 * glossary, memory, and repeated words are known besides. */
export type SpellLanguage = 'en' | 'es' | 'fr'

const CORE: Record<SpellLanguage, string> = {
  en: `the of and a an to in is you that it he was for on are as with his they i at be this have from or one had by words but not what all were we when your can said there use each which she do how their if will up other about out many then them these so some her would make like him into time has look two more write go see number no way could people my than first water been call who oil its now find long down day did get come made may part over new sound take only little work know place year live me back give most very after thing our just name good sentence man think say great where help through much before line right too mean old any same tell boy follow came want show also around form three small set put end does another well large must big even such because turn here why ask went men read need land different home us move try kind hand picture again change off play spell air away animal house point page letter mother answer found study still learn should world high every near add food between own below country plant last father keep tree never start city earth eye light thought head under story saw left few while along might close something seem next hard open example begin life always those both paper together got group often run don't can't won't isn't didn't you're i'm he's she's it's we've that's what who where when why how all any no yes please thank thanks sorry hello goodbye mister miss doctor captain know think feel want need love hate kill die dead alive blood gun fight war city night day morning home house door room street car man woman girl boy child people friend enemy mother father brother sister son daughter king queen god hell heaven damn shit fuck bastard bitch son daughter husband wife baby kid guy lady sir madam come came going gone get got take took see saw look looking watch hear heard speak talk tell told say said ask answer call called wait stop listen remember forget believe hope wish try trying help hurt pain afraid scared angry happy sad tired hungry ready sure right wrong true false real never always sometimes maybe perhaps really very too much many little more most other another same different first last next new old young good bad big small long short high low black white red blue green dark light hot cold fast slow easy hard difficult important careful quickly slowly suddenly finally already still yet just even also only back away down up out off over under again once here there everywhere somewhere nowhere inside outside behind front left right far near home away together alone alive dead free open closed broken lost found hidden secret truth lie lied lying promise swear please hurry run running walk walking stand standing sit sitting fall falling rise rising wake sleeping dream dreaming remember sword curse myself yourself himself herself themselves`,
  es: `he ha has han hemos había habías habían soy eres somos sois son era eras éramos eran estoy estás estamos están estaba estabas estaban tengo tienes tenemos tenéis tienen tenía tenías tenían puedo puedes podemos podéis pueden quiero quieres queremos queréis quieren sé sabes sabemos saben voy vas vamos vais van iba ibas iban el la los las un una unos unas de del en y o que es se no si sí por para con sin sobre entre hasta desde como más pero sus le ya este esta esto estos estas ese esa eso aquel aquella mi tu su nuestro vuestro me te nos lo la le les se qué quién dónde cuándo cómo por qué porque cuando donde quien todo toda todos todas otro otra otros otras mismo misma mucho mucha muchos muchas poco poca más menos muy tan también solo sólo ya aún todavía siempre nunca jamás quizás tal vez acaso bien mal así aquí ahí allí acá allá cerca lejos dentro fuera arriba abajo delante detrás antes después ahora luego hoy ayer mañana anoche siempre pronto tarde temprano hombre mujer niño niña chico chica señor señora señorita doctor capitán madre padre hermano hermana hijo hija amigo amiga enemigo rey reina dios diablo infierno cielo muerte muerto viva vivo sangre pistola guerra ciudad noche día mañana casa puerta habitación calle coche gente persona mundo vida tiempo año vez cosa nombre lugar momento parte caso punto forma gobierno país problema hecho trabajo semana ejemplo cuerpo ojo mano cabeza cara pelo boca nariz oreja cuello pecho espalda brazo pierna pie dedo corazón alma mente idea palabra historia verdad mentira secreto promesa gracias por favor perdón hola adiós sí no bueno buena malo mala grande pequeño pequeña largo larga corto corta alto alta bajo baja nuevo nueva viejo vieja joven primero primera último última siguiente otro otra mismo misma diferente difícil fácil importante cuidado rápido lenta despacio de repente finalmente ya todavía justo incluso también solo atrás lejos abajo arriba fuera encima debajo otra vez una vez aquí allí en todas partes en alguna parte en ninguna parte dentro fuera detrás delante izquierda derecha lejos cerca casa juntos sola solo vivo muerta libre abierto cerrada roto perdida encontrado escondido secreto verdad mentira prometo juro por favor rápido corre corriendo camina caminando de pie sentado cayendo levantando despierta durmiendo soñando recuerda recibido recibida gracias favor hecho hecha dicho dicha puesto puesta visto vista vuelto vuelta muerto muerta abierto abierta escrito escrita roto rota resuelto resuelta cubierto cubierta descubierto descubierta impreso impresa satisfecho satisfecha`,
  fr: `suis es sommes êtes sont étais était étions étiez étaient ai as avons avez ont avais avait avions aviez avaient vais vas va allons allez vont allais allait peux peut pouvons pouvez peuvent veux veut voulons voulez veulent sais sait savons savez savent l'ai l'as l'a l'avons l'avez l'ont j'ai j'avais c'est n'est qu'il qu'elle d'un d'une l'homme le la les un une des de du au aux en et ou que qui quoi dont où quand comment pourquoi parce que est sont je tu il elle nous vous ils elles mon ma mes ton ta tes son sa ses notre nos votre vos leur leurs ce cet cette ces celui celle ceci cela même autre autres tout toute tous toutes chaque aucun aucune quelque quelques plusieurs beaucoup peu plus moins très trop assez bien mal ainsi ici là là-bas près loin dedans dehors dessus dessous devant derrière avant après maintenant ensuite aujourd'hui hier demain toujours jamais souvent parfois peut-être aussi seulement déjà encore enfin soudainement lentement rapidement homme femme enfant garçon fille monsieur madame docteur capitaine mère père frère sœur fils fille ami amie ennemi roi reine dieu diable enfer ciel mort morte vivant vivante sang pistolet guerre ville nuit jour matin maison porte chambre rue voiture gens personne monde vie temps année fois chose nom lieu moment partie cas point forme pays problème fait travail semaine exemple corps œil main tête visage cheveux bouche nez oreille cou poitrine dos bras jambe pied doigt cœur âme esprit idée mot histoire vérité mensonge secret promesse merci pardon bonjour au revoir oui non bon bonne mauvais mauvaise grand grande petit petite long longue court courte haut haute bas basse nouveau nouvelle vieux vieille jeune premier première dernier dernière suivant suivante autre même différent difficile facile important attention vite lentement soudainement finalement déjà encore juste même aussi seulement arrière loin bas haut dehors dessus dessous encore une fois ici là partout quelque part nulle part dedans dehors derrière devant gauche droite loin près maison ensemble seul seule vivant morte libre ouvert fermée cassé perdue trouvé caché secret vérité mensonge promets jure merci vite cours courant marche marchant debout assis tombant levant réveille dormant rêvant souviens reçu reçue merci faveur fait faite dit dite mis mise vu vue revenu revenue mort morte ouvert ouverte écrit écrite cassé cassée résolu résolue couvert couverte découvert découverte imprimé imprimée satisfait satisfaite`,
}

const fold = (word: string) =>
  /^[\x20-\x7e]*$/.test(word)
    ? word.toLocaleLowerCase()
    : word
        .toLocaleLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/œ/g, 'oe')
        .replace(/æ/g, 'ae')

/** One Hunspell affix rule: a word carrying its flag derives a form by
 * removing `strip` and adding `add` at its end (suffix) or start
 * (prefix), when the word matches `condition` there. `cross` says the
 * rule combines with one from the other end. */
interface AffixRule {
  kind: 'PFX' | 'SFX'
  strip: string
  add: string
  condition: RegExp | null
  cross: boolean
}

interface Vocabulary {
  /** Every known base word: the core, plus the full dictionary's once it
   * is registered. */
  words: Set<string>
  /** The affix flags each dictionary word carries. */
  flags: Map<string, string[]>
  /** Affix rules by the text they add, so a form finds the rules that
   * could have derived it by its own ending or beginning. */
  suffixes: Map<string, { flag: string; rule: AffixRule }[]>
  prefixes: Map<string, { flag: string; rule: AffixRule }[]>
  /** Affix rules by flag, for deriving a candidate word's forms. */
  rulesByFlag: Map<string, AffixRule[]>
  /** Base words by folded trigram, for finding suggestions without
   * measuring the distance to the whole dictionary. Null while only the
   * small core is held, which is measured whole. */
  byTrigram: Map<string, string[]> | null
  /** Derived forms already generated for suggestion candidates. */
  derived: Map<string, string[]>
}

const cores = new Map<SpellLanguage, Set<string>>()
function core(language: SpellLanguage): Set<string> {
  let held = cores.get(language)
  if (!held) {
    held = new Set(CORE[language].split(/\s+/))
    cores.set(language, held)
  }
  return held
}

const vocabularies = new Map<SpellLanguage, Vocabulary>()
function vocabulary(language: SpellLanguage): Vocabulary {
  let held = vocabularies.get(language)
  if (!held) {
    held = {
      words: new Set(core(language)),
      flags: new Map(),
      suffixes: new Map(),
      prefixes: new Map(),
      rulesByFlag: new Map(),
      byTrigram: null,
      derived: new Map(),
    }
    vocabularies.set(language, held)
  }
  return held
}

/** Registers `language`'s full Hunspell dictionary over its core: the
 * word list (`dic`) and the affix rules (`aff`) as downloaded and
 * verified by the desktop command. From then on a word is known when the
 * dictionary holds it or an affix rule derives it from a word it holds,
 * so conjugations and plurals pass, and suggestions come from the whole
 * dictionary. Registering again replaces the dictionary, core kept. */
export function registerDictionary(language: SpellLanguage, dic: string, aff: string): void {
  const held = vocabulary(language)
  const words = new Set(core(language))
  const flags = new Map<string, string[]>()
  const suffixes = new Map<string, { flag: string; rule: AffixRule }[]>()
  const prefixes = new Map<string, { flag: string; rule: AffixRule }[]>()
  const rulesByFlag = new Map<string, AffixRule[]>()

  let flagMode: 'char' | 'long' | 'num' | 'utf8' = 'char'
  let forbidden = ''
  const cross = new Map<string, boolean>()
  const rules: { flag: string; rule: AffixRule }[] = []
  for (const line of aff.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/)
    if (parts[0] === 'FLAG' && parts[1]) {
      flagMode =
        parts[1] === 'long'
          ? 'long'
          : parts[1] === 'num'
            ? 'num'
            : parts[1] === 'UTF-8'
              ? 'utf8'
              : 'char'
    } else if (parts[0] === 'FORBIDDENWORD' && parts[1]) {
      forbidden = parts[1]
    } else if ((parts[0] === 'PFX' || parts[0] === 'SFX') && parts[1] && parts[2]) {
      const kind = parts[0]
      const flag = parts[1]
      if (parts.length === 4 && /^\d+$/.test(parts[3]!)) {
        cross.set(`${kind}\u0000${flag}`, parts[2] === 'Y')
      } else if (parts.length >= 5) {
        let condition: RegExp | null = null
        if (parts[4] !== '.') {
          try {
            condition = new RegExp(kind === 'SFX' ? `${parts[4]}$` : `^${parts[4]}`)
          } catch {
            continue
          }
        }
        rules.push({
          flag,
          rule: {
            kind,
            strip: parts[2] === '0' ? '' : parts[2]!,
            // An addition may carry continuation flags after a slash;
            // second-order derivation is left to the core endings.
            add: parts[3] === '0' ? '' : parts[3]!.split('/')[0]!,
            condition,
            cross: false,
          },
        })
      }
    }
  }
  for (const { flag, rule } of rules) {
    rule.cross = cross.get(`${rule.kind}\u0000${flag}`) ?? false
    const byAdd = rule.kind === 'SFX' ? suffixes : prefixes
    const heldRules = byAdd.get(rule.add) ?? []
    heldRules.push({ flag, rule })
    byAdd.set(rule.add, heldRules)
    const flagged = rulesByFlag.get(flag) ?? []
    flagged.push(rule)
    rulesByFlag.set(flag, flagged)
  }

  const splitFlags = (heldFlags: string): string[] => {
    if (!heldFlags) return []
    if (flagMode === 'long') {
      return Array.from({ length: heldFlags.length / 2 }, (_, i) =>
        heldFlags.slice(i * 2, i * 2 + 2),
      )
    }
    if (flagMode === 'num') return heldFlags.split(',')
    return [...heldFlags]
  }
  for (const line of dic.split(/\r?\n/).slice(1)) {
    const entry = line.trim().split(/[\t ]/)[0]
    if (!entry) continue
    const slash = entry.lastIndexOf('/')
    const word = (slash > 0 ? entry.slice(0, slash) : entry).replace(/\\\//g, '/').toLowerCase()
    if (!word || /^\d+$/.test(word)) continue
    const wordFlags = slash > 0 ? splitFlags(entry.slice(slash + 1)) : []
    if (forbidden && wordFlags.includes(forbidden)) continue
    words.add(word)
    if (wordFlags.length) {
      flags.set(word, [...new Set([...(flags.get(word) ?? []), ...wordFlags])])
    }
  }

  const byTrigram = new Map<string, string[]>()
  for (const word of words) {
    const folded = fold(word)
    for (let i = 0; i + 3 <= folded.length; i += 1) {
      const trigram = folded.slice(i, i + 3)
      const bucket = byTrigram.get(trigram) ?? []
      bucket.push(word)
      byTrigram.set(trigram, bucket)
    }
  }
  held.words = words
  held.flags = flags
  held.suffixes = suffixes
  held.prefixes = prefixes
  held.rulesByFlag = rulesByFlag
  held.byTrigram = byTrigram
  held.derived = new Map()
}

/** Whether an affix rule of `held` derives `lower` from a dictionary
 * word: a suffix, a prefix, or both where both rules allow crossing.
 * The base a rule points back to must carry the rule's flag and match
 * its condition, as Hunspell checks a form. */
function affixKnown(lower: string, held: Vocabulary): boolean {
  const carries = (base: string, flag: string) => held.flags.get(base)?.includes(flag) ?? false
  const suffixBases: { base: string; flag: string; rule: AffixRule }[] = []
  for (let length = 0; length <= Math.min(lower.length, 12); length += 1) {
    const add = length === 0 ? '' : lower.slice(-length)
    for (const { flag, rule } of held.suffixes.get(add) ?? []) {
      const base = lower.slice(0, lower.length - length) + rule.strip
      if (carries(base, flag) && (!rule.condition || rule.condition.test(base))) return true
      suffixBases.push({ base, flag, rule })
    }
  }
  for (let length = 0; length <= Math.min(lower.length, 12); length += 1) {
    const add = lower.slice(0, length)
    for (const { flag, rule } of held.prefixes.get(add) ?? []) {
      const base = rule.strip + lower.slice(length)
      if (carries(base, flag) && (!rule.condition || rule.condition.test(base))) return true
      if (!rule.cross) continue
      // A crossed form: this prefix over a suffixed form of the base.
      for (const suffixed of suffixBases) {
        if (!suffixed.rule.cross) continue
        const crossed = rule.strip + suffixed.base.slice(length)
        if (
          suffixed.base.startsWith(add) &&
          carries(crossed, flag) &&
          carries(crossed, suffixed.flag) &&
          (!rule.condition || rule.condition.test(crossed)) &&
          (!suffixed.rule.condition || suffixed.rule.condition.test(crossed))
        ) {
          return true
        }
      }
    }
  }
  return false
}

/** Whether `word` is known in `language`, or in the project's own words,
 * allowing a plain plural or verb ending on a known stem, and, once the
 * full dictionary is registered, any form its affix rules derive. */
function known(word: string, language: SpellLanguage, extra: Set<string>): boolean {
  const lower = word.toLocaleLowerCase()
  const held = vocabulary(language)
  const { words } = held
  // An unaccented spelling of an accented word (`recu` for `reçu`) is not
  // known: it is questioned below, with the accented form suggested.
  if (words.has(lower) || extra.has(lower)) return true
  if (held.byTrigram && affixKnown(lower, held)) return true
  const endings =
    language === 'en'
      ? ['s', 'es', 'ed', 'ing', 'ly', "'s"]
      : language === 'es'
        ? ['s', 'es', 'o', 'a', 'os', 'as', 'e', 'an', 'en', 'aba', 'ado', 'ada', 'ando']
        : ['s', 'e', 'es', 'ent', 'ait', 'ant', 'é', 'ée']
  return endings.some(
    (ending) =>
      lower.endsWith(ending) &&
      (words.has(lower.slice(0, -ending.length)) || extra.has(lower.slice(0, -ending.length))),
  )
}

function distance(a: string, b: string): number {
  let previousPrevious: number[] = []
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i]
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(
        previous[j]! + 1,
        current[j - 1]! + 1,
        previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
        // A transposed pair, as OCR and fingers both make, is one typo.
        i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]
          ? previousPrevious[j - 2]! + 1
          : Number.POSITIVE_INFINITY,
      )
    }
    previousPrevious = previous
    previous = current
  }
  return previous[b.length]!
}

/** The forms `word`'s affix flags derive from it, for suggesting the
 * form a typo meant rather than its dictionary lemma. Generated only
 * for suggestion candidates and kept. */
function derivedForms(word: string, held: Vocabulary): string[] {
  let forms = held.derived.get(word)
  if (forms) return forms
  forms = []
  for (const flag of held.flags.get(word) ?? []) {
    for (const rule of held.rulesByFlag.get(flag) ?? []) {
      if (rule.condition && !rule.condition.test(word)) continue
      if (rule.kind === 'SFX') {
        if (rule.strip && !word.endsWith(rule.strip)) continue
        forms.push(word.slice(0, word.length - rule.strip.length) + rule.add)
      } else {
        if (rule.strip && !word.startsWith(rule.strip)) continue
        forms.push(rule.add + word.slice(rule.strip.length))
      }
    }
  }
  held.derived.set(word, forms)
  return forms
}

/** What `lower` may have meant in `language`, nearest first: dictionary
 * words and their derived forms a typo away, plus the project's own
 * words. With the full dictionary registered, candidates come from the
 * trigram index instead of measuring every word. */
function suggestionsFor(lower: string, language: SpellLanguage, extra: Set<string>): string[] {
  const held = vocabulary(language)
  const limit = lower.length <= 4 ? 1 : 2
  let candidates: Iterable<string>
  if (held.byTrigram) {
    const found = new Set<string>(extra)
    const folded = fold(lower)
    for (let i = 0; i + 3 <= folded.length; i += 1) {
      for (const word of held.byTrigram.get(folded.slice(i, i + 3)) ?? []) found.add(word)
    }
    // A short word's typo can break every trigram it has; the core,
    // which holds the short common words, is measured whole besides.
    for (const word of core(language)) found.add(word)
    candidates = found
  } else {
    candidates = [...held.words, ...extra]
  }
  const scored = new Map<string, number>()
  const consider = (candidate: string) => {
    if (Math.abs(candidate.length - lower.length) > limit && fold(candidate) !== fold(lower)) return
    const apart =
      fold(candidate) === fold(lower) && candidate !== lower ? 0 : distance(lower, candidate)
    if (apart <= limit && apart < (scored.get(candidate) ?? Number.POSITIVE_INFINITY)) {
      scored.set(candidate, apart)
    }
  }
  for (const candidate of candidates) {
    consider(candidate)
    if (held.byTrigram && Math.abs(candidate.length - lower.length) <= limit + 6) {
      for (const form of derivedForms(candidate, held)) consider(form)
    }
  }
  const coreWords = core(language)
  return [...scored]
    .sort(
      (a, b) =>
        a[1] - b[1] ||
        Number(coreWords.has(b[0])) - Number(coreWords.has(a[0])) ||
        a[0].localeCompare(b[0]),
    )
    .slice(0, 3)
    .map(([candidate]) => candidate)
}

/** One questioned word in one text, with what it may have meant. */
export interface SpellIssue {
  entry: SearchEntry
  word: string
  suggestions: string[]
}

/** The spelling pass: each entry read in its box's language — a box with no
 * language is left alone — and a word questioned only when a known word is
 * a typo away, with that word as the suggestion. Nothing is corrected
 * here; applying a suggestion is the reviewer's click. `extra` holds the
 * project's own words: glossary and memory terms, and names its texts
 * repeat, which are known however a dictionary spells them. */
export function spellIssues(
  entries: SearchEntry[],
  languages: Record<SearchField, SpellLanguage | null>,
  extra: string[],
  skipApproved: boolean,
): SpellIssue[] {
  const repeated = new Map<string, number>()
  for (const entry of entries) {
    for (const word of entry.text.match(/[\p{L}][\p{L}'’-]*/gu) ?? []) {
      const lower = word.toLocaleLowerCase()
      repeated.set(lower, (repeated.get(lower) ?? 0) + 1)
    }
  }
  const own = new Set<string>([
    ...extra.flatMap((term) =>
      (term.match(/[\p{L}][\p{L}'’-]*/gu) ?? []).map((word) => word.toLocaleLowerCase()),
    ),
    ...[...repeated].filter(([, count]) => count >= 3).map(([word]) => word),
  ])
  const issues: SpellIssue[] = []
  const seen = new Set<string>()
  for (const entry of entries) {
    const language = languages[entry.field]
    if (!language || entry.locked || (skipApproved && entry.approved)) continue
    for (const word of entry.text.match(/[\p{L}][\p{L}'’-]*/gu) ?? []) {
      if (word.length < 3 || known(word, language, own)) continue
      const key = `${entry.layer}\u0000${entry.field}\u0000${word.toLocaleLowerCase()}`
      if (seen.has(key)) continue
      seen.add(key)
      const suggestions = suggestionsFor(word.toLocaleLowerCase(), language, own)
      if (suggestions.length) issues.push({ entry, word, suggestions })
    }
  }
  return issues
}

/** One word a dictionary questions in OCR text, with the known words it
 * may have meant, nearest first. */
export interface QuestionedWord {
  word: string
  suggestions: string[]
}

/** The words of `text` a dictionary questions, for the OCR review: read
 * in whichever of the known languages fits best (the recognizer does not
 * say which it read), a word is questioned only when a known word sits a
 * typo away, as in the spelling pass, so names pass in silence. Nothing
 * is corrected; the words and their likely readings are only named for
 * the reviewer, who applies one by hand or saves it as a correction. */
export function questionedWordSuggestions(text: string): QuestionedWord[] {
  const words = text.match(/[\p{L}][\p{L}'’-]*/gu) ?? []
  if (!words.length) return []
  const languages: SpellLanguage[] = ['en', 'es', 'fr']
  const fit = languages
    .map((language) => ({
      language,
      known: words.filter((word) => known(word, language, new Set())).length,
    }))
    .sort((a, b) => b.known - a.known)[0]!
  // No language knows even half the words: not one of them, or names and
  // sound effects, which a dictionary has no business questioning. A
  // short title defeats that count with its names alone, though, so
  // when the fit fails a word is still questioned if a known word sits
  // a single typo away from it — names and sound effects sit farther
  // than that, and pass as before.
  const fits = fit.known * 2 >= words.length
  const questioned: QuestionedWord[] = []
  for (const word of words) {
    if (word.length < 3 || known(word, fit.language, new Set())) continue
    // A capitalized word is a name until proven otherwise; shouted
    // lettering (all capitals) is still questioned.
    if (/^\p{Lu}\p{Ll}+$/u.test(word)) continue
    if (questioned.some((held) => held.word === word)) continue
    const suggestions = suggestionsFor(word.toLocaleLowerCase(), fit.language, new Set())
    if (!suggestions.length) continue
    if (
      !fits &&
      !suggestions.some(
        (suggestion) => distance(word.toLocaleLowerCase(), suggestion.toLocaleLowerCase()) === 1,
      )
    )
      continue
    questioned.push({ word, suggestions })
  }
  return questioned
}

export function questionedWords(text: string): string[] {
  return questionedWordSuggestions(text).map(({ word }) => word)
}
