export type Fetcher = typeof fetch
export class ProviderUnavailable extends Error {}
export class InvalidProviderResponse extends Error {}
export class ProviderAuthenticationError extends Error {}
export async function requestJson(fetcher: Fetcher, url: string, init: RequestInit, timeoutMs: number): Promise<unknown> {
  try {
    init.signal?.throwIfAborted()
    const signal = init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
    const response = await fetcher(url, { ...init, redirect: 'error', signal })
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) throw new ProviderAuthenticationError('The notes provider rejected the API key. Reconnect in AI Provider settings.')
      if (response.status === 429) throw new ProviderUnavailable('The notes provider rate limit was reached. Try generating notes later.')
      if (response.status >= 500) throw new ProviderUnavailable('The notes provider is temporarily unavailable.')
      throw new Error('The notes provider returned HTTP ' + response.status + '.')
    }
    return await response.json() as unknown
  } catch (error) {
    if (init.signal?.aborted) throw new DOMException('Notes paused for recording.', 'AbortError')
    if (error instanceof SyntaxError) throw new InvalidProviderResponse('The notes provider returned invalid JSON.')
    if (error instanceof Error && error.message.startsWith('The notes provider')) throw error
    if (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)) throw new ProviderUnavailable('Notes generation timed out. Automatic processing will retry; completed sections are retained.')
    throw new ProviderUnavailable('The notes provider could not be reached.')
  }
}
