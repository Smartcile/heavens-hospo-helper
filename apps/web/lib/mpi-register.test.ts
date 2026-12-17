import { describe, expect, it } from 'vitest'
import {
  MPI_REGISTER_CHANGED_MARKUP_HTML,
  MPI_REGISTER_EMPTY_RESULTS_HTML,
  MPI_REGISTER_FCP_FORM_HTML,
  MPI_REGISTER_FCP_RESULTS_HTML,
  MPI_REGISTER_IMPORTER_FORM_HTML,
  MPI_REGISTER_IMPORTER_RESULTS_HTML,
} from './__fixtures__/mpi-pages'
import {
  MPI_REGISTER_LINKS,
  MPI_REGISTER_LAYOUT_ERROR,
  MPI_RESOURCE_LINKS,
  buildRegisterPostPairs,
  classifyRegisterResponse,
  decodeHtmlEntities,
  extractRegisterForm,
  findKeywordInputName,
  mpiCertificateTitle,
  normaliseRegisterKeyword,
  parseDmyDate,
  parseRegisterResults,
  registerNameLabel,
  registerPostBody,
  registerResultToCertificate,
} from './mpi-register'

const FORM_HTML = `
<html><body>
<form id="j_id0:j_id2" action="/publicregister/FoodImporterSearch" method="post">
  <input type="hidden" name="com.salesforce.visualforce.ViewState" value="VIEWSTATE&amp;1" />
  <input type="hidden" name="com.salesforce.visualforce.ViewStateVersion" value="abc123" />
  <input type="text" name="j_id0:j_id2:searchParams:searchcriteria:j_id10:keyword" value="" />
  <select name="j_id0:j_id2:searchParams:searchcriteria:status">
    <option value="">--None--</option>
    <option value="Registered" selected="selected">Registered</option>
  </select>
  <input type="submit" name="j_id0:j_id2:searchParams:searchcriteria:j_id20" value="Search" />
</form>
</body></html>`

// Live Visualforce pages keep ViewState* hidden inputs outside the form in
// <span id="ajax-view-state">; a POST without them returns zero dataRows.
const OUTSIDE_VIEWSTATE_HTML = `
<html><body>
<span id="ajax-view-state">
  <input type="hidden" name="com.salesforce.visualforce.ViewState" value="STATE&amp;OUTSIDE" />
  <input type="hidden" name="com.salesforce.visualforce.ViewStateVersion" value="ver-1" />
  <input type="hidden" name="com.salesforce.visualforce.ViewStateMAC" value="mac%2B1" />
  <input type="hidden" name="unrelatedField" value="ignore-me" />
</span>
<form id="j_id0:j_id2" action="/publicregister/FoodImporterSearch" method="post">
  <input type="text" name="j_id0:j_id2:searchParams:searchcriteria:j_id10:keyword" value="" />
  <input type="submit" name="j_id0:j_id2:searchParams:searchcriteria:j_id20" value="Search" />
</form>
<div><input type="text" name="otherPageSearch" value="nope" /></div>
</body></html>`

const DUPLICATE_VIEWSTATE_HTML = `
<html><body>
<span id="ajax-view-state">
  <input type="hidden" name="com.salesforce.visualforce.ViewState" value="OUTSIDE" />
  <input type="hidden" name="com.salesforce.visualforce.ViewStateVersion" value="OUT-V" />
  <input type="hidden" name="com.salesforce.visualforce.ViewStateMAC" value="OUT-M" />
</span>
<form id="j_id0:j_id2" action="/publicregister/FoodImporterSearch" method="post">
  <input type="hidden" name="com.salesforce.visualforce.ViewState" value="IN-FORM" />
  <input type="text" name="j_id0:j_id2:searchParams:searchcriteria:j_id10:keyword" value="" />
</form>
</body></html>`

const IMPORTER_HTML = `
<table>
<tr class="dataRow even"><td class="dataCell"><a href="/x">//FIMP000345</a></td><td class="dataCell">Registered</td><td class="dataCell">02/08/2027</td><td class="dataCell">Tasti Products Limited</td><td class="dataCell">Tasti &amp; Co</td><td class="dataCell">9421000000000</td><td class="dataCell">12 Rosebank Road, Avondale</td><td class="dataCell">Auckland</td><td class="dataCell">-</td></tr>
<tr class="dataRow odd"><td class="dataCell"><a href="/x">FIMP000999</a></td><td class="dataCell">Suspended</td><td class="dataCell"></td><td class="dataCell">Other Importer Ltd</td><td class="dataCell"></td><td></td><td class="dataCell">1 Main St</td><td class="dataCell">Hamilton</td><td class="dataCell">Suspension Type A</td></tr>
<tr class="headerRow"><td class="dataCell">Header</td></tr>
</table>`

const FCP_HTML = `
<table>
<tr class="dataRow"><td class="dataCell"><a>//AKC001793/1</a></td><td class="dataCell">Template FCP</td><td class="dataCell">Template FCP - Food Service</td><td class="dataCell">Registered</td><td class="dataCell">Tasti Foods Ltd</td><td class="dataCell">Tasti</td><td class="dataCell">1 Factory Road</td><td class="dataCell">Auckland</td></tr>
</table>`

describe('MPI register form extraction', () => {
  it('extracts inputs, selects, submit inputs and ViewState from the form', () => {
    const form = extractRegisterForm(FORM_HTML)
    expect(form.action).toBe('/publicregister/FoodImporterSearch')
    const names = form.inputs.map((i) => i.name)
    expect(names).toContain('com.salesforce.visualforce.ViewState')
    expect(names).toContain('j_id0:j_id2:searchParams:searchcriteria:j_id10:keyword')
    expect(names).toContain('j_id0:j_id2:searchParams:searchcriteria:j_id20')
    expect(names).toContain('j_id0:j_id2:searchParams:searchcriteria:status')
    expect(form.inputs.find((i) => i.name === 'com.salesforce.visualforce.ViewState')?.value).toBe('VIEWSTATE&1')
    expect(form.inputs.find((i) => i.name.endsWith(':status'))?.value).toBe('Registered')
    expect(findKeywordInputName(form.inputs)).toBe('j_id0:j_id2:searchParams:searchcriteria:j_id10:keyword')
  })

  it('collects ViewState hidden inputs from outside the form in span#ajax-view-state', () => {
    const form = extractRegisterForm(OUTSIDE_VIEWSTATE_HTML)
    const byName = Object.fromEntries(form.inputs.map((i) => [i.name, i.value]))
    expect(byName['com.salesforce.visualforce.ViewState']).toBe('STATE&OUTSIDE')
    expect(byName['com.salesforce.visualforce.ViewStateVersion']).toBe('ver-1')
    expect(byName['com.salesforce.visualforce.ViewStateMAC']).toBe('mac%2B1')
    // Only ViewState* hidden inputs are pulled from the page.
    expect(byName['unrelatedField']).toBeUndefined()
    expect(byName['otherPageSearch']).toBeUndefined()

    const keywordName = findKeywordInputName(form.inputs)!
    const pairs = buildRegisterPostPairs(form.inputs, keywordName, 'Tasti')
    const map = Object.fromEntries(pairs)
    expect(map[keywordName]).toBe('Tasti')
    expect(map['AJAXREQUEST']).toBe('_viewRoot')
    expect(map['com.salesforce.visualforce.ViewState']).toBe('STATE&OUTSIDE')
    expect(map['com.salesforce.visualforce.ViewStateVersion']).toBe('ver-1')
    expect(map['com.salesforce.visualforce.ViewStateMAC']).toBe('mac%2B1')
    expect(map['j_id0:j_id2:searchParams:searchcriteria:j_id20']).toBe('Search')
    const body = registerPostBody(pairs)
    expect(body).toContain('com.salesforce.visualforce.ViewState=STATE%26OUTSIDE')
    expect(body).toContain('com.salesforce.visualforce.ViewStateVersion=ver-1')
    expect(body).toContain('com.salesforce.visualforce.ViewStateMAC=mac%252B1')
    expect(body).toContain('AJAXREQUEST=_viewRoot')
    expect(body).toContain('j_id0%3Aj_id2%3AsearchParams%3Asearchcriteria%3Aj_id10%3Akeyword=Tasti')
    expect(pairs.filter(([k]) => k === 'com.salesforce.visualforce.ViewState')).toHaveLength(1)
  })

  it('keeps the in-form ViewState value when a page-level duplicate exists', () => {
    const form = extractRegisterForm(DUPLICATE_VIEWSTATE_HTML)
    const viewStates = form.inputs.filter((i) => i.name === 'com.salesforce.visualforce.ViewState')
    expect(viewStates).toEqual([{ name: 'com.salesforce.visualforce.ViewState', value: 'IN-FORM' }])
    const names = form.inputs.map((i) => i.name)
    expect(names).toContain('com.salesforce.visualforce.ViewStateVersion')
    expect(names).toContain('com.salesforce.visualforce.ViewStateMAC')
    expect(new Set(names).size).toBe(names.length)
  })

  it('returns empty for HTML with no form and null keyword input', () => {
    expect(extractRegisterForm('<div>nope</div>')).toEqual({ action: null, inputs: [] })
    expect(findKeywordInputName([{ name: 'x', value: '' }])).toBeNull()
  })

  it('builds the POST pairs with keyword + AJAXREQUEST and preserves ViewState/submit', () => {
    const form = extractRegisterForm(FORM_HTML)
    const keywordName = findKeywordInputName(form.inputs)!
    const pairs = buildRegisterPostPairs(form.inputs, keywordName, 'Tasti')
    const map = Object.fromEntries(pairs)
    expect(map[keywordName]).toBe('Tasti')
    expect(map['AJAXREQUEST']).toBe('_viewRoot')
    expect(map['com.salesforce.visualforce.ViewState']).toBe('VIEWSTATE&1')
    expect(map['j_id0:j_id2:searchParams:searchcriteria:j_id20']).toBe('Search')
    expect(pairs.filter(([k]) => k === 'AJAXREQUEST')).toHaveLength(1)
    const body = registerPostBody(pairs)
    expect(body).toContain('AJAXREQUEST=_viewRoot')
    expect(body).toContain(`j_id0%3Aj_id2%3AsearchParams%3Asearchcriteria%3Aj_id10%3Akeyword=Tasti`)
  })

  it('normalises keywords', () => {
    expect(normaliseRegisterKeyword('  Tasti  Products ')).toBe('Tasti Products')
    expect(normaliseRegisterKeyword('a')).toBeNull()
    expect(normaliseRegisterKeyword('   ')).toBeNull()
    expect(normaliseRegisterKeyword('///')).toBeNull()
    expect(normaliseRegisterKeyword('ab')).toBe('ab')
  })
})

describe('MPI register result parsing', () => {
  it('parses food importer dataRows', () => {
    const rows = parseRegisterResults(IMPORTER_HTML, 'FOOD_IMPORTER')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      register: 'FOOD_IMPORTER',
      registrationNumber: 'FIMP000345',
      status: 'Registered',
      expiryDate: '02/08/2027',
      expiresOn: '2027-08-02',
      legalName: 'Tasti Products Limited',
      tradingName: 'Tasti & Co',
      nzbn: '9421000000000',
      physicalLocation: '12 Rosebank Road, Avondale',
      townCity: 'Auckland',
      suspensionType: null,
    })
    expect(rows[1]).toMatchObject({
      registrationNumber: 'FIMP000999',
      status: 'Suspended',
      expiryDate: null,
      expiresOn: null,
      tradingName: null,
      suspensionType: 'Suspension Type A',
    })
  })

  it('parses FCP/NP dataRows', () => {
    const rows = parseRegisterResults(FCP_HTML, 'FOOD_CONTROL_PLAN')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      register: 'FOOD_CONTROL_PLAN',
      registrationNumber: 'AKC001793/1',
      registrationType: 'Template FCP',
      fcpTemplateType: 'Template FCP - Food Service',
      status: 'Registered',
      legalName: 'Tasti Foods Ltd',
      tradingName: 'Tasti',
      physicalLocation: '1 Factory Road',
      townCity: 'Auckland',
      expiresOn: null,
      expiryDate: null,
    })
  })

  it('parses day-first dates and rejects impossible dates', () => {
    expect(parseDmyDate('02/08/2027')).toBe('2027-08-02')
    expect(parseDmyDate('31/02/2027')).toBeNull()
    expect(parseDmyDate('2027-08-02')).toBe('2027-08-02')
    expect(parseDmyDate('not a date')).toBeNull()
    expect(parseDmyDate(null)).toBeNull()
  })

  it('maps a register row to a supplier certificate input', () => {
    const importer = parseRegisterResults(IMPORTER_HTML, 'FOOD_IMPORTER')[0]
    const cert = registerResultToCertificate(importer)
    expect(cert).toMatchObject({
      title: 'MPI FOOD IMPORTER REGISTRATION',
      kind: 'FOOD_REGISTRATION',
      reference: 'FIMP000345',
      expiresOn: '2027-08-02',
      sourceUrl: MPI_REGISTER_LINKS.importerRegister,
    })
    expect(cert.notes).toContain('LEGAL NAME: Tasti Products Limited')
    expect(cert.notes).toContain('STATUS: Registered')
    expect(cert.notes).toContain('NZBN: 9421000000000')

    const fcp = parseRegisterResults(FCP_HTML, 'FOOD_CONTROL_PLAN')[0]
    const fcpCert = registerResultToCertificate(fcp, 'https://example.test')
    expect(fcpCert.title).toBe('MPI FOOD CONTROL PLAN / NATIONAL PROGRAMME REGISTRATION')
    expect(fcpCert.expiresOn).toBeNull()
    expect(fcpCert.sourceUrl).toBe('https://example.test')
    expect(fcpCert.notes).toContain('REGISTRATION TYPE: Template FCP')
    expect(mpiCertificateTitle('FOOD_CONTROL_PLAN')).toMatch(/NATIONAL PROGRAMME/)
    expect(registerNameLabel('FOOD_IMPORTER')).toContain('IMPORTER')
    expect(MPI_RESOURCE_LINKS).toHaveLength(4)
  })

  it('decodes HTML entities', () => {
    expect(decodeHtmlEntities('A &amp; B &#39;C&#x27; &lt;d&gt; &rsquo;')).toBe("A & B 'C' <d> '")
  })
})

describe('captured MPI register fixtures', () => {
  it('extracts the live FCP form (keyword, submit, selects and out-of-form ViewState)', () => {
    const form = extractRegisterForm(MPI_REGISTER_FCP_FORM_HTML)
    expect(form.action).toBe('/publicregister/PublicRegisterSearch')
    expect(findKeywordInputName(form.inputs)).toBe('j_id0:j_id2:searchParams:j_id7:j_id10:keyword')
    const map = Object.fromEntries(form.inputs.map((i) => [i.name, i.value]))
    expect(map['j_id0:j_id2:searchParams:j_id4:j_id5']).toBe('Search')
    expect(map['j_id0:j_id2:searchParams:j_id7:j_id15:RegistrationType']).toBe('')
    expect(map['com.salesforce.visualforce.ViewState']).toBe('FCP-VIEWSTATE')
    expect(map['com.salesforce.visualforce.ViewStateVersion']).toBe('202612152056450000')
    expect(map['com.salesforce.visualforce.ViewStateMAC']).toBe('FCP-VIEWSTATEMAC')

    const keywordName = findKeywordInputName(form.inputs)!
    const pairs = buildRegisterPostPairs(form.inputs, keywordName, 'Tasti')
    const posted = Object.fromEntries(pairs)
    expect(posted[keywordName]).toBe('Tasti')
    expect(posted.AJAXREQUEST).toBe('_viewRoot')
    expect(posted['com.salesforce.visualforce.ViewState']).toBe('FCP-VIEWSTATE')
    expect(posted['j_id0:j_id2:searchParams:j_id4:j_id5']).toBe('Search')
    // Multi-selects post one blank "Any …" value, matching the live POST.
    expect(posted['j_id0:j_id2:searchParams:j_id7:j_id12:RegistrationAuthority']).toBe('')
    expect(posted['j_id0:j_id2:searchParams:j_id7:j_id15:RegistrationType']).toBe('')
  })

  it('extracts the live Food Importer form (keyword, submit and out-of-form ViewState)', () => {
    const form = extractRegisterForm(MPI_REGISTER_IMPORTER_FORM_HTML)
    expect(form.action).toBe('/publicregister/FoodImporterSearch')
    expect(findKeywordInputName(form.inputs)).toBe('j_id0:j_id2:searchParams:searchcriteria:j_id10:keyword')
    const map = Object.fromEntries(form.inputs.map((i) => [i.name, i.value]))
    expect(map['j_id0:j_id2:searchParams:j_id5:j_id6']).toBe('Search')
    expect(map['com.salesforce.visualforce.ViewState']).toBe('IMP-VIEWSTATE')
    expect(map['com.salesforce.visualforce.ViewStateVersion']).toBe('202612152056450000')
    expect(map['com.salesforce.visualforce.ViewStateMAC']).toBe('IMP-VIEWSTATEMAC')

    const keywordName = findKeywordInputName(form.inputs)!
    const posted = Object.fromEntries(buildRegisterPostPairs(form.inputs, keywordName, 'Tasti'))
    expect(posted[keywordName]).toBe('Tasti')
    expect(posted.AJAXREQUEST).toBe('_viewRoot')
    expect(posted['com.salesforce.visualforce.ViewState']).toBe('IMP-VIEWSTATE')
  })

  it('parses the captured Food Importer Tasti results and classifies them OK', () => {
    const rows = parseRegisterResults(MPI_REGISTER_IMPORTER_RESULTS_HTML, 'FOOD_IMPORTER')
    expect(rows).toHaveLength(3)
    expect(rows[0]).toMatchObject({
      register: 'FOOD_IMPORTER',
      registrationNumber: 'FIMP000345',
      status: 'Registered',
      expiryDate: '02/08/2027',
      expiresOn: '2027-08-02',
      legalName: 'Tasti Products Limited',
      tradingName: null,
      nzbn: '9429000002356',
      physicalLocation: '753 Te Atatu Road Te Atatu Peninsula',
      townCity: 'Auckland',
      suspensionType: null,
    })
    expect(rows[1]).toMatchObject({ registrationNumber: 'FIMP011053', legalName: 'Tradetastic International Limited' })
    expect(rows[2]).toMatchObject({ registrationNumber: 'FIMP014160', legalName: 'Fantastic Foods Limited' })
    expect(classifyRegisterResponse(MPI_REGISTER_IMPORTER_RESULTS_HTML, rows)).toBe('OK')
  })

  it('parses the captured FCP Tasti results and classifies them OK', () => {
    const rows = parseRegisterResults(MPI_REGISTER_FCP_RESULTS_HTML, 'FOOD_CONTROL_PLAN')
    expect(rows).toHaveLength(3)
    expect(rows[0]).toMatchObject({
      register: 'FOOD_CONTROL_PLAN',
      registrationNumber: 'AKC001793/1',
      registrationType: 'Template FCP',
      fcpTemplateType: 'MPI Issued Template (s.39)',
      status: 'Registered',
      legalName: 'Madaan Food Services Limited',
      tradingName: 'Tasti Hut',
      physicalLocation: '30 Fair Mall Otara',
      townCity: 'Auckland',
      expiresOn: null,
      expiryDate: null,
    })
    expect(rows[1]).toMatchObject({
      registrationNumber: 'AKC009669/1',
      legalName: "Man O'War Vineyards Limited",
      tradingName: "Man O' War Vineyard's Tasting Room",
    })
    expect(rows[2]).toMatchObject({ registrationNumber: 'AKC010053/1', registrationType: 'NP Level 1' })
    expect(classifyRegisterResponse(MPI_REGISTER_FCP_RESULTS_HTML, rows)).toBe('OK')
  })

  it('classifies a genuine empty result page as EMPTY', () => {
    const rows = parseRegisterResults(MPI_REGISTER_EMPTY_RESULTS_HTML, 'FOOD_CONTROL_PLAN')
    expect(rows).toEqual([])
    expect(classifyRegisterResponse(MPI_REGISTER_EMPTY_RESULTS_HTML, rows)).toBe('EMPTY')
  })

  it('classifies changed markup and empty bodies as UNEXPECTED', () => {
    expect(parseRegisterResults(MPI_REGISTER_CHANGED_MARKUP_HTML, 'FOOD_IMPORTER')).toEqual([])
    expect(classifyRegisterResponse(MPI_REGISTER_CHANGED_MARKUP_HTML, [])).toBe('UNEXPECTED')
    expect(classifyRegisterResponse('', [])).toBe('UNEXPECTED')
    expect(MPI_REGISTER_LAYOUT_ERROR).toContain('LAYOUT UNEXPECTED')
  })
})
