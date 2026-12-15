/*
 * Il raggio di «ragiona»: una luce che gira attorno al cubo su un'orbita
 * inclinata, davanti in basso e dietro in alto, con la coda che sfuma; gli
 * occhi fanno lo stesso giro. Le stesse misure sono scritte nello shader
 * (gpu/shader.ts, `RAY_ORBIT` e `RAY_THICK`): se cambiano qui, cambiano anche là.
 */
import type { Vec3 } from "./math";

export const RAY = {
  /** Raggio dell'orbita, dal centro del corpo. */
  radius: 1.5,
  /** Inclinazione attorno all'asse orizzontale: negativa, la parte bassa passa davanti. */
  tilt: -0.95,
  /** Un poco di rotazione nel piano, così l'orbita non è dritta. */
  roll: 0.35,
  /** Lunghezza della coda, in radianti. */
  tail: 2.9,
  /** Spessore alla testa. */
  thickness: 0.09,
};

/** Il punto dell'orbita all'angolo `phi`, dal centro del corpo, nel mondo (y in alto, z verso chi guarda). */
export function rayPoint(phi: number): Vec3 {
  const X = RAY.radius * Math.cos(phi);
  const Y = RAY.radius * Math.sin(phi);
  const x = Math.cos(RAY.roll) * X - Math.sin(RAY.roll) * Y;
  const y = Math.sin(RAY.roll) * X + Math.cos(RAY.roll) * Y;
  return [x, Math.cos(RAY.tilt) * y, Math.sin(RAY.tilt) * y];
}
