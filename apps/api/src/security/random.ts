import { randomInt } from "node:crypto";

/** Uniform float in [0, 1) from the OS CSPRNG, for the one draw of a wheel. */
export const cryptoRandom = () => randomInt(0, 2 ** 48 - 1) / (2 ** 48 - 1);
