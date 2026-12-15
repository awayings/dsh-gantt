// Primary model routes tracked on the metric timeline, in display order.
// No imports here — keep it safe for Node and the browser.

/** Model routes whose daily prompt-cache hit rate is plotted. */
export const CACHE_HIT_MODELS = ['go-cheap', 'go-pro', 'fast']

/**
 * Timeline metric key for one tracked model's daily cache hit rate.
 * @param {string} model
 * @returns {string}
 */
export function cacheHitMetricKey(model) {
  return `cacheHit.${model}`
}
