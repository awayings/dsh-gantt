import { useEffect, useState } from 'react'
import { formatDateTime } from '../dates.js'
import { requestJson } from '../hooks.js'
import { Dialog } from './primitives.js'
import { h } from '../dom.js'

/** One pending knowledge suggestion awaiting user confirmation. */
export function KnowledgeDialog({ t, locale, onClose }) {
  const [state, setState] = useState({ status: 'loading', data: null, error: null })
  const [busyId, setBusyId] = useState(null)
  const [actionError, setActionError] = useState(null)

  useEffect(() => {
    let active = true
    requestJson('api/gantt/knowledge/suggestions')
      .then((data) => {
        if (!active) return
        setState({ status: 'ready', data, error: null })
      })
      .catch((failure) => {
        if (!active) return
        setState({
          status: 'error',
          data: null,
          error: failure instanceof Error ? failure.message : String(failure),
        })
      })
    return () => {
      active = false
    }
  }, [])

  const act = async (id, action) => {
    setBusyId(id)
    setActionError(null)
    try {
      await requestJson(`api/gantt/knowledge/suggestions/${action}`, {
        method: 'POST',
        body: JSON.stringify({ id }),
      })
      setState((previous) => {
        const current = /** @type {any} */ (previous.data)
        const suggestions = current.suggestions.filter(suggestion => suggestion.id !== id)
        return {
          ...previous,
          data: {
            ...previous.data,
            suggestions,
            pendingCount: suggestions.length,
          },
        }
      })
    } catch (failure) {
      setActionError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusyId(null)
    }
  }

  const data = state.data
  const items = data?.suggestions ?? []
  return h(Dialog, {
    title: t('knowledge.title'),
    closeLabel: t('actions.close'),
    onClose,
    wide: true,
    footer: h('div', { className: 'gantt-dialog-foot-right' },
      h('span', { className: 'gantt-knowledge-meta' },
        data === null ? '' : t('knowledge.count').replace('{count}', String(data.pendingCount))),
      h('button', { className: 'gantt-btn', type: 'button', onClick: onClose }, t('actions.close')),
    ),
  },
  data === null
    ? h('p', { className: 'gantt-dialog-note' }, state.status === 'error' ? state.error : t('knowledge.loading'))
    : h('p', { className: 'gantt-dialog-note' },
      t('knowledge.note')
        .replace('{limit}', String(data.limit))
        .replace('{ttl}', String(data.ttlDays))),
  actionError === null
    ? null
    : h('div', { className: 'gantt-form-error' }, t('knowledge.error').replace('{error}', actionError)),
  data !== null && items.length === 0
    ? h('p', { className: 'gantt-dialog-note' }, t('knowledge.empty'))
    : null,
  data !== null && items.length > 0
    ? h('div', { className: 'gantt-knowledge-list' },
      items.map(suggestion => h('div', { key: suggestion.id, className: 'gantt-knowledge-item' },
        h('div', { className: 'gantt-knowledge-head' },
          h('span', { className: 'gantt-knowledge-kind' }, t(`knowledge.kind.${suggestion.kind}`)),
          h('span', { className: 'gantt-knowledge-title' }, suggestion.title),
          h('span', { className: 'gantt-knowledge-meta' },
            t('knowledge.created').replace('{when}', formatDateTime(suggestion.createdAt, locale))),
        ),
        suggestion.task === null
          ? null
          : h('span', { className: 'gantt-knowledge-meta' },
            t('knowledge.task').replace('{label}', suggestion.task.label).replace('{title}', suggestion.task.title)),
        h('div', { className: 'gantt-knowledge-content' }, suggestion.content),
        suggestion.tags.length > 0
          ? h('div', { className: 'gantt-knowledge-tags' },
            suggestion.tags.map(tag => h('span', { key: tag, className: 'gantt-tag-chip' },
              h('span', { className: 'gantt-tag-name' }, tag))))
          : null,
        h('div', { className: 'gantt-knowledge-actions' },
          h('button', {
            className: 'gantt-btn gantt-btn-danger',
            type: 'button',
            disabled: busyId !== null,
            onClick: () => act(suggestion.id, 'discard'),
          }, t('knowledge.discard')),
          h('button', {
            className: 'gantt-btn gantt-btn-primary',
            type: 'button',
            disabled: busyId !== null,
            onClick: () => act(suggestion.id, 'accept'),
          }, t('knowledge.accept')),
        ),
      )),
    )
    : null,
  )
}
