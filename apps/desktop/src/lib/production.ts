import { createContext, useContext } from "react";

/** Whether the connection this part of the app works on is labelled Production.
 *  Supplied by the connection providers. */
export const ProductionContext = createContext(false);

export const useProduction = (): boolean => useContext(ProductionContext);
