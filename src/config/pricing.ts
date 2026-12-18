/**
 * Regular Pro pricing used in display copy. ONE place to change it.
 *
 * Stripe is the source of truth for what customers are actually billed (the
 * price behind STRIPE_PRICE_ID_PRO_ANNUAL). This file only drives the numbers
 * shown on the site and used for reference calculations; keep it equal to the
 * Stripe price. Promotional pricing (for example the TOP3CITY code, $199 for
 * the first year) is a Stripe promotion code applied at checkout and is
 * intentionally NOT configured here.
 *
 * History: the original plan was $500/year (see theprd.md); the current
 * regular price is $399/year.
 */
export const PRO_ANNUAL_PRICE_USD = 399;
export const PRO_ANNUAL_PRICE_CENTS = PRO_ANNUAL_PRICE_USD * 100;
/** "$399" */
export const PRO_ANNUAL_PRICE = `$${PRO_ANNUAL_PRICE_USD}`;
/** "$399/year" */
export const PRO_ANNUAL_PRICE_PER_YEAR = `${PRO_ANNUAL_PRICE}/year`;
