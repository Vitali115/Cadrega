import { liveSide } from "../bots/cubo";

/** The canvas a face's frames and its rest are drawn on, CSS pixels across: the Bot Cubo's live
 *  drawing, half as large again as the face, centred on it (jumps and turns leave the box). */
export const faceCanvas = (size: number) => liveSide(size);
