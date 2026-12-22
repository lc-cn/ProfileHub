import type { ReactNode } from 'react'

type DocsArticleProps = {
  title: string
  description?: string
  children: ReactNode
}

/**
 * 标准文档正文页：与 OAuth2 长文页区分，此处为单栏版心 + prose。
 */
export function DocsArticle({ title, description, children }: DocsArticleProps) {
  return (
    <div className="docs-doc-shell">
      <div className="mx-auto w-full max-w-[min(100%,52rem)] px-4 py-10 sm:px-6 sm:py-14 lg:px-8 xl:px-10">
        <header className="mb-8 space-y-3 border-b border-border pb-8">
          <h1 className="text-2xl font-semibold leading-9 sm:text-3xl sm:leading-10">{title}</h1>
          {description ? (
            <p className="leading-7 text-muted-foreground">{description}</p>
          ) : null}
        </header>
        <div className="docs-prose space-y-10">{children}</div>
      </div>
    </div>
  )
}
