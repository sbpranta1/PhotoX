import { createContext, useContext, type RefObject } from 'react'
/** The main scrolling element of the app shell (the timeline observes and scrolls it). */
export const ScrollCtx = createContext<RefObject<HTMLElement | null>>({ current: null })
export const useScrollRoot = () => useContext(ScrollCtx)
