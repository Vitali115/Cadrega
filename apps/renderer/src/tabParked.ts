import { createContext } from "react";

/** The tab is mounted out of sight: what only redraws it waits until it comes back. */
export const TabParked = createContext(false);

/** The tab is in front of its panel: what takes the keyboard takes it then. */
export const TabInFront = createContext(true);
