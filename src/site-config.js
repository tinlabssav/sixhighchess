/**
 * Milestone 9: who runs Turrifex, in ONE place. The Privacy Policy, the Terms of Use and the Credits show these.
 * Replace every value in square brackets before launch; `npm run check:launch` lists what is left.
 * Names start with SITE because the page puts every source file into one scope.
 */
export const SITE_CONFIG = Object.freeze({
  /** Your full name, as the person responsible for the site and its data. */
  operatorName: '[YOUR NAME]',
  /** Where you can be reached by post, or at least your city and country (ask your reviewer what is required). */
  operatorAddress: '[YOUR POSTAL ADDRESS]',
  /** The address people write to about privacy, deletion requests, reports and the terms. */
  contactEmail: '[CONTACT EMAIL]',
  /** The date the reviewed texts take effect, for example 2027-01-15. */
  legalUpdated: '[DATE]',
  /**
   * While true, the Privacy Policy and the Terms of Use carry a DRAFT marker at the top. Set it to false only after the
   * texts have been reviewed.
   */
  legalDraft: true,
});
