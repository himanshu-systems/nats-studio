import { createContext, useContext } from "react";

/**
 * Whether this page is the one on screen. Pages stay mounted in the background,
 * and those must not keep polling: left running for hours that's a steady load
 * on the app and on every server it has visited.
 */
export const InFront = createContext(true);

export const useInFront = (): boolean => useContext(InFront);
