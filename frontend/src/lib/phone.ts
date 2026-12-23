/** Phone-size layout: tools open as a bottom sheet (portrait) or a side sheet (landscape). */
export const PHONE_QUERY = '(max-width: 600px), (max-height: 500px) and (pointer: coarse)'

const matches = (query: string) => typeof window.matchMedia === 'function' && window.matchMedia(query).matches

export const isPhone = () => matches(PHONE_QUERY)

/** Touch screens have no hover, so copy says "tap" instead of "click" or "hover". */
export const isTouch = () => matches('(pointer: coarse)')
