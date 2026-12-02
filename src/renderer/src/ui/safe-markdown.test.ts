import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { SafeMarkdown } from './SafeMarkdown'
describe('safe Ask Markdown',()=>{
  it('renders headings, lists, GFM tables and code while blocking HTML, images and active URLs',()=>{
    const open=vi.fn()
    const text='# Answer\n\n- List item\n\n| Name | Result |\n| --- | --- |\n| Vinxa | Done |\n\n```js\nconst x = 1\n```\n\n<script>alert(1)</script>\n\n![leak](https://evil.example/collect)\n\n[bad](javascript:alert(1))\n\n[review](https://example.com)'
    const html=renderToStaticMarkup(createElement(SafeMarkdown,{text,openLink:open}))
    for(const tag of ['<h1>','<li>','<table>','<code'])expect(html).toContain(tag)
    for(const tag of ['<script','<img','<iframe','href=','javascript:'])expect(html).not.toContain(tag)
    expect(html).toContain('review</button>')
    expect(open).not.toHaveBeenCalled()
  })
})
