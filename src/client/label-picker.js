// Searchable multi-select dropdown for the Gantt page's label filter.
//
// The filter still uses the encoded preset:/tag: strings from label-filter.js
// and the same OR-union semantics; only the presentation folds the growing
// label row into one trigger plus a searchable popover.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { h } from './dom.js'
import { PRESET_LABELS, presetLabel, tagLabel } from './label-filter.js'

/**
 * Human-readable name of one encoded label, without its count.
 * @param {string} label
 * @param {(key: string) => string} t
 * @returns {string}
 */
export function labelName(label, t) {
  if (label.startsWith('preset:')) return t(`filter.${label.slice('preset:'.length)}`)
  if (label.startsWith('tag:')) return `#${label.slice('tag:'.length)}`
  return label
}

/**
 * @typedef {{ label: string, kind: 'preset' | 'tag', text: string, title?: string }} LabelOption
 */

/**
 * A compact filter trigger with a searchable multi-select option list.
 * @param {{
 *   labels: Set<string>,
 *   presetIds: Record<string, Set<string>>,
 *   tagStats: [string, number][],
 *   byId: Map<string, any>,
 *   t: (key: string) => string,
 *   onToggle: (label: string) => void,
 *   onClear: () => void,
 * }} props
 */
export function LabelPicker({ labels, presetIds, tagStats, byId, t, onToggle, onClear }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const triggerRef = useRef(null)
  const searchRef = useRef(null)
  const close = useCallback(() => {
    setOpen(false)
    if (triggerRef.current) triggerRef.current.focus()
  }, [])

  useEffect(() => {
    if (!open) return undefined
    const onPointerDown = (event) => {
      if (event.target instanceof Element && event.target.closest('.gantt-label-wrap')) return
      setOpen(false)
    }
    const onKeyDown = (event) => {
      if (event.key === 'Escape') close()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open, close])

  useEffect(() => {
    if (open && searchRef.current) searchRef.current.focus()
  }, [open])

  useEffect(() => {
    if (!open) setQuery('')
  }, [open])

  /** @type {LabelOption[]} */
  const options = useMemo(() => {
    const presets = PRESET_LABELS.map(preset => ({
      label: presetLabel(preset),
      kind: /** @type {const} */ ('preset'),
      text: `${t(`filter.${preset}`)} (${[...presetIds[preset]].filter(id => byId.has(id)).length})`,
      title: t('filter.presetHint'),
    }))
    const tags = tagStats.map(([tag, count]) => ({
      label: tagLabel(tag),
      kind: /** @type {const} */ ('tag'),
      text: `#${tag} (${count})`,
      title: `#${tag} (${count})`,
    }))
    return [...presets, ...tags]
  }, [presetIds, tagStats, byId, t])

  const needle = query.trim().toLowerCase()
  const visible = needle === ''
    ? options
    : options.filter(option => option.text.toLowerCase().includes(needle))
  const selected = [...labels].map(label => labelName(label, t))
  const summary = selected.length === 0 ? t('filter.all') : selected.join(', ')

  return h('div', { className: 'gantt-label-wrap' },
    h('button', {
      ref: triggerRef,
      className: 'gantt-btn gantt-label-trigger',
      type: 'button',
      'data-action': 'label-picker',
      'data-active': labels.size > 0 ? 'true' : undefined,
      'aria-haspopup': 'dialog',
      'aria-controls': 'gantt-label-pop',
      'aria-expanded': open ? 'true' : 'false',
      'aria-label': `${t('filter.label')}: ${summary}`,
      title: `${t('filter.label')}: ${summary}`,
      onClick: () => setOpen(current => !current),
    },
    h('span', { className: 'gantt-label-prefix' }, `${t('filter.label')}:`),
    h('span', { className: 'gantt-label-value' },
      selected.length === 0 ? t('filter.all') : selected[0],
    ),
    selected.length > 1
      ? h('span', { className: 'gantt-label-more' }, `+${selected.length - 1}`)
      : null,
    h('span', { className: 'gantt-label-caret', 'aria-hidden': 'true' }, open ? '▴' : '▾'),
    ),
    open
      ? h('div', { id: 'gantt-label-pop', className: 'gantt-label-pop', role: 'dialog', 'aria-label': t('filter.label') },
        h('input', {
          ref: searchRef,
          className: 'gantt-input gantt-label-search',
          type: 'search',
          value: query,
          placeholder: t('filter.search'),
          'aria-label': t('filter.search'),
          'data-action': 'label-search',
          onChange: event => setQuery(event.target.value),
        }),
        h('div', { className: 'gantt-label-list', role: 'group', 'aria-label': t('filter.label') },
          h('button', {
            className: 'gantt-tag-option gantt-tag-all',
            type: 'button',
            title: t('filter.presetHint'),
            'data-label': 'all',
            'data-kind': 'preset',
            'data-active': labels.size === 0 ? 'true' : undefined,
            'aria-pressed': labels.size === 0 ? 'true' : 'false',
            onClick: () => {
              onClear()
              close()
            },
          }, t('filter.all')),
          visible.map(option => h('button', {
            key: option.label,
            className: 'gantt-tag-option',
            type: 'button',
            title: option.title,
            'data-label': option.label,
            'data-kind': option.kind,
            'data-active': labels.has(option.label) ? 'true' : undefined,
            'aria-pressed': labels.has(option.label) ? 'true' : 'false',
            onClick: () => onToggle(option.label),
          }, option.text)),
          visible.length === 0
            ? h('div', { className: 'gantt-label-empty' }, t('filter.searchEmpty'))
            : null,
        ),
      )
      : null,
  )
}
