/**
 * Tier gratuito de IA, en pausa: la IA funciona solo con la clave del usuario.
 *
 * Es el unico interruptor. El proxy, la cuota y sus tablas siguen en el codigo
 * para poder recuperarlo; al ponerlo en `true` hay que revisar tambien los
 * textos de README, SECURITY.md y docs/, que ya no lo mencionan.
 */
export const FREE_AI_TIER: boolean = false;
