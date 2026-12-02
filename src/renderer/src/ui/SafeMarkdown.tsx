import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

export function SafeMarkdown({text, openLink}: {text:string; openLink:(url:string)=>void}) {
  return <div className="answer-markdown"><Markdown remarkPlugins={[remarkGfm]} skipHtml
    disallowedElements={['img', 'script', 'iframe', 'style', 'object', 'embed', 'video', 'audio', 'source']}
    components={{a: ({href, children}) => {
      let safe = false
      try { const url = new URL(href ?? ''); safe = ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password } catch { /* Render unsupported links as inert text. */ }
      return safe ? <button type="button" className="markdown-link" onClick={() => openLink(href!)}>{children}</button> : <span>{children}</span>
    }}}>{text}</Markdown></div>
}
