// Synthetic, anonymised licence text fixtures for #417 extraction tests.
// These are NOT real certificates and contain no personal data — every name,
// number, date and authority below is invented. Real example PDFs were not
// supplied with the issue; the parser is layout-tolerant and these fixtures
// pin the three layouts (Duty Manager certificate, DLC notice, police notice).

export const DUTY_MANAGER_CERTIFICATE_TEXT = [
  "NEW ZEALAND MANAGER'S CERTIFICATE",
  'DUTY MANAGER CERTIFICATE',
  '',
  'This is to certify that JANE Q EXAMPLE',
  'has been granted this certificate.',
  '',
  'Licence Number: DM-2026/00417',
  'Holder Name: JANE Q EXAMPLE',
  'Licence Type: DUTY MANAGER CERTIFICATE',
  'Issued On: 05/06/2026',
  'Expiry Date: 05/06/2027',
  'Issuing Authority: AUCKLAND COUNCIL',
].join('\n')

export const DLC_CERTIFICATE_TEXT = [
  'DISTRICT LICENSING COMMITTEE',
  'AUCKLAND DISTRICT LICENSING COMMITTEE',
  '',
  "NOTICE OF MANAGER'S CERTIFICATE",
  'Certificate No.: MGR-0042/2026',
  'Holder Name: SAM P EXAMPLE',
  "Licence Type: MANAGER'S CERTIFICATE (ALCOHOL)",
  'Date of Issue: 12 March 2026',
  'Expiry Date: 11 March 2027',
  'Issued By: AUCKLAND DISTRICT LICENSING COMMITTEE',
].join('\n')

export const POLICE_CERTIFICATE_TEXT = [
  'NEW ZEALAND POLICE',
  'LICENCE NOTIFICATION',
  '',
  'Reference No: POL-2026-8891',
  'Holder Name: ALEX R EXAMPLE',
  'Licence Type: DUTY MANAGER CERTIFICATE',
  'Issued: 1 July 2026',
  'Valid Until: 30 June 2027',
  'Issuing Authority: NEW ZEALAND POLICE',
].join('\n')
