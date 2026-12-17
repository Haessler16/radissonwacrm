import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  KnowledgePublishWarning,
  PUBLISH_WARNING_BODY,
  PUBLISH_WARNING_NO_PREVIOUS,
  PUBLISH_WARNING_PREVIOUS,
} from './publish-warning'

describe('KnowledgePublishWarning (unified pre-publish warning)', () => {
  it('shows the pre-publish warning and says the previous version will be archived', () => {
    const html = renderToStaticMarkup(
      <KnowledgePublishWarning hasPreviousVersion />,
    )
    expect(html).toContain('role="note"')
    expect(html).toContain(PUBLISH_WARNING_BODY)
    expect(html).toContain(PUBLISH_WARNING_PREVIOUS)
    expect(html).not.toContain(PUBLISH_WARNING_NO_PREVIOUS)
    expect(html).toContain('será arquivada e substituída')
  })

  it('keeps the same warning when there is no known previous version, with a conditional archive note', () => {
    const html = renderToStaticMarkup(
      <KnowledgePublishWarning hasPreviousVersion={false} />,
    )
    expect(html).toContain(PUBLISH_WARNING_BODY)
    expect(html).toContain(PUBLISH_WARNING_NO_PREVIOUS)
    expect(html).not.toContain(PUBLISH_WARNING_PREVIOUS)
    expect(html).toContain('será arquivada e substituída')
  })
})
