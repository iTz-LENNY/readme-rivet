import GithubSlugger from 'github-slugger'

const attributes = String.raw`(?:"[^"]*"|'[^']*'|[^'">])*`
const htmlToken = new RegExp(`<(/?)([a-z][a-z0-9]*)(?![a-z0-9-])(${attributes})>|[^<]+|<`, 'gi')
const attribute = /(?<=\s)([a-z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi
const linkAttributes = { a: ['href'], img: ['src', 'srcset'], source: ['src', 'srcset'], video: ['src'] }
const ignoreComment = /<!--\s*rivet-ignore\s*-->/g
const phrasing = new Set(['paragraph', 'heading', 'emphasis', 'strong', 'link', 'linkReference'])

export function* nodes(tree) {
  yield tree
  for (const child of tree.children ?? []) yield* nodes(child)
}

function lineOf(node, text, index) {
  return node.position.start.line + text.slice(0, index).split(/\r\n?|\n/).length - 1
}

// Blank out comments without moving anything after them.
function withoutComments(html) {
  return html.replace(/<!--[\s\S]*?(?:-->|$)/g, comment => comment.replace(/[^\r\n]/g, ' '))
}

function* tags(html) {
  for (const { 0: text, 1: slash, 2: name, 3: rest, index } of html.matchAll(htmlToken)) {
    if (!name) {
      yield { text }
      continue
    }
    const start = index + 1 + slash.length + name.length
    const values = [...rest.matchAll(attribute)].map(match => {
      const value = match[2] ?? match[3] ?? match[4]
      const quote = match[4] === undefined ? 1 : 0
      return { name: match[1].toLowerCase(), value, index: start + match.index + match[0].length - quote - value.length }
    })
    yield { name: name.toLowerCase(), closing: Boolean(slash), attributes: values }
  }
}

// An icon can leave a space beside the text. Accept the anchor with and without its hyphen.
function addHeading(ids, slugger, label) {
  const id = slugger.slug(label.trim())
  ids.add(id)
  if (id && /^\s/.test(label)) ids.add('-' + id)
  if (id && /\s$/.test(label)) ids.add(id + '-')
}

// GitHub creates anchors for Markdown and HTML headings and keeps ids from any element.
export function anchors(tree) {
  const ids = new Set()
  const slugger = new GithubSlugger()
  let heading
  for (const node of nodes(tree)) {
    if (node.type === 'heading') {
      const label = [...nodes(node)]
        .filter(n => n.type === 'text' || n.type === 'inlineCode')
        .map(n => n.value).join('')
      addHeading(ids, slugger, label)
    } else if (node.type === 'html') {
      for (const tag of tags(withoutComments(node.value))) {
        if (tag.text) {
          // Slugs drop punctuation, so entities such as &amp; can go too.
          if (heading !== undefined) heading += tag.text.replace(/&(?:[a-z]+|#\w+);/gi, '')
          continue
        }
        for (const { name, value } of tag.attributes) {
          if (name === 'id' || name === 'name') ids.add(value)
        }
        if (!/^h[1-6]$/.test(tag.name)) continue
        if (tag.closing && heading !== undefined) addHeading(ids, slugger, heading.replace(/\s+/g, ' '))
        heading = tag.closing ? undefined : ''
      }
    } else if (heading !== undefined && (node.type === 'text' || node.type === 'inlineCode')) {
      heading += node.value
    }
  }
  return ids
}

function* htmlLinks(node, source) {
  const html = withoutComments(node.value)
  const { start, end } = node.position
  // Quoted or indented HTML drops its line prefixes, so its offsets cannot be trusted.
  const exact = source.slice(start.offset, end.offset) === node.value
  for (const tag of tags(html)) {
    for (const { name, value, index } of tag.attributes ?? []) {
      if (!linkAttributes[tag.name]?.includes(name)) continue
      const urls = name === 'srcset'
        ? [...value.matchAll(/(?:^\s*|,\s+)([^\s,]+)/g)].map(m => [m[1], m.index + m[0].length - m[1].length])
        : [[value, 0]]
      for (const [raw, offset] of urls) {
        const at = index + offset
        yield {
          url: raw.replaceAll('&amp;', '&').trim(),
          line: lineOf(node, html, at),
          range: exact ? [start.offset + at, start.offset + at + raw.length] : undefined,
        }
      }
    }
  }
}

// Only an optional title can follow the address, so an address inside the link text never matches.
const afterAddress = /^>?(?:\s+(?:"(?:\\[^]|[^"\\])*"|'(?:\\[^]|[^'\\])*'|\((?:\\[^]|[^()\\])*\)))?\s*\)?$/

function markdownRange(node, source) {
  const { start, end } = node.position
  const text = source.slice(start.offset, end.offset)
  for (let at = text.lastIndexOf(node.url); at > 0; at = text.lastIndexOf(node.url, at - 1)) {
    const after = at + node.url.length
    if (/\](?:\(|:)\s*<?$/.test(text.slice(0, at)) && afterAddress.test(text.slice(after))) {
      return [start.offset + at, start.offset + after]
    }
  }
}

export function* links(tree, source) {
  for (const node of nodes(tree)) {
    // The parser reads the footnote [^1]: Deprecated. as a link definition.
    if (node.type === 'definition' && node.identifier.startsWith('^')) continue
    if (['link', 'image', 'definition'].includes(node.type)) {
      yield { url: node.url, line: node.position.start.line, range: markdownRange(node, source) }
    } else if (node.type === 'html') {
      yield* htmlLinks(node, source)
    } else if (node.type === 'text' && node.value.includes('](')) {
      // Markdown shows [text](a path.md) as plain text because of the space.
      const { start, end } = node.position
      const exact = source.slice(start.offset, end.offset) === node.value
      for (const match of node.value.matchAll(/\]\(([^()<>[\]\r\n]+ [^()<>[\]\r\n]+)\)/g)) {
        const at = match.index + 2
        yield {
          url: match[1].trim().replaceAll(' ', '%20'),
          line: lineOf(node, node.value, at),
          range: exact ? [start.offset + at, start.offset + at + match[1].length] : undefined,
          unescaped: true,
        }
      }
    }
  }
}

// A comment covers its own line. On a line of its own it also covers the next block.
export function ignoredLines(tree) {
  const ignored = new Set()
  for (const parent of nodes(tree)) {
    for (const [index, node] of (parent.children ?? []).entries()) {
      const comments = node.type === 'html' ? [...node.value.matchAll(ignoreComment)] : []
      for (const { index: at } of comments) ignored.add(lineOf(node, node.value, at))
      if (!comments.length || phrasing.has(parent.type) || node.value.trim() !== comments[0][0]) continue
      const next = parent.children[index + 1]?.position
      for (let n = next?.start.line; n <= next?.end.line; n++) ignored.add(n)
    }
  }
  return ignored
}
