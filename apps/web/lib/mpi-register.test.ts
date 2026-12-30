import { describe, expect, it } from 'vitest'
import {
  MPI_REGISTER_CHANGED_MARKUP_HTML,
  MPI_REGISTER_EMPTY_RESULTS_HTML,
  MPI_REGISTER_FCP_FORM_HTML,
  MPI_REGISTER_FCP_GET_WITH_NAV_HTML,
  MPI_REGISTER_FCP_LINKED_RESULTS_HTML,
  MPI_REGISTER_FCP_RESULTS_HTML,
  MPI_REGISTER_IMPORTER_FORM_HTML,
  MPI_REGISTER_IMPORTER_RESULTS_HTML,
  MPI_REGISTER_REGISTRATION_DETAIL_HTML,
  MPI_REGISTER_REGISTRATION_DETAIL_INVALID_EXPIRY_HTML,
  MPI_REGISTER_REGISTRATION_DETAIL_MISSING_EXPIRY_HTML,
  MPI_REGISTER_SITE_DETAIL_HTML,
  MPI_REGISTER_SITE_DETAIL_MISSING_LINK_HTML,
} from './__fixtures__/mpi-pages'
import {
  MPI_REGISTER_LINKS,
  MPI_REGISTER_LAYOUT_ERROR,
  MPI_RESOURCE_LINKS,
  buildFollowUpPostPairs,
  buildRegisterPostPairs,
  classifyRegisterResponse,
  decodeHtmlEntities,
  extractPageViewStateInputs,
  extractRegisterForm,
  extractRegisterForms,
  findKeywordInputName,
  mpiCertificateTitle,
  normaliseRegisterKeyword,
  parentRegistrationNumber,
  parseDmyDate,
  parseJsfcljsCall,
  parseRegisterResults,
  parseRegisterRowSiteLinks,
  parseRegistrationDetailExpiry,
  parseRowSiteLink,
  parseSiteDetailRegistrationLink,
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
    expect(parseDmyDate('7/08/2027')).toBe('2027-08-07')
    expect(parseDmyDate('07/08/2027')).toBe('2027-08-07')
    expect(parseDmyDate('31/02/2027')).toBeNull()
    expect(parseDmyDate('13/13/2027')).toBeNull()
    expect(parseDmyDate('00/08/2027')).toBeNull()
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
    // #660 — a resolved FCP expiry (from the parent registration detail) is kept.
    const resolvedFcpCert = registerResultToCertificate(
      { ...fcp, expiryDate: '7/08/2027', expiresOn: '2027-08-07' },
      'https://example.test',
    )
    expect(resolvedFcpCert.expiresOn).toBe('2027-08-07')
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

const ROW_ONCLICK =
  "jsfcljs(document.getElementById('j_id0:j_id30'),'j_id0:j_id30:searchResults:j_id31:0:j_id41,j_id0:j_id30:searchResults:j_id31:0:j_id41,paramSiteId,a1O6F00000CRngHUAT','')"

describe('MPI FCP registration-detail chain helpers (#660)', () => {
  it('strips the site suffix to the parent registration number', () => {
    expect(parentRegistrationNumber('MPI000631/17')).toBe('MPI000631')
    expect(parentRegistrationNumber('AKC001793/1')).toBe('AKC001793')
    expect(parentRegistrationNumber('MPI000631')).toBe('MPI000631')
    expect(parentRegistrationNumber('  MPI000631/2  ')).toBe('MPI000631')
  })

  it('parses jsfcljs onclick calls and ignores script function definitions', () => {
    expect(parseJsfcljsCall(ROW_ONCLICK)).toEqual({
      formId: 'j_id0:j_id30',
      params: [
        ['j_id0:j_id30:searchResults:j_id31:0:j_id41', 'j_id0:j_id30:searchResults:j_id31:0:j_id41'],
        ['paramSiteId', 'a1O6F00000CRngHUAT'],
      ],
      target: '',
    })
    const siteDetailOnclick =
      "jsfcljs(document.getElementById('j_id0:j_id2'),'j_id0:j_id2:j_id32:j_id37,j_id0:j_id2:j_id32:j_id37,paramSiteId,a1O6F00000CRngHUAT','_top')"
    expect(parseJsfcljsCall(siteDetailOnclick)).toMatchObject({
      formId: 'j_id0:j_id2',
      target: '_top',
    })
    expect(parseJsfcljsCall('function jsfcljs(form, nvp, target) { form.submit(); }')).toBeNull()
    expect(parseJsfcljsCall('onclick="not a call"')).toBeNull()
    expect(parseJsfcljsCall('')).toBeNull()
  })

  it('extracts every form on the GET page while extractRegisterForm still picks j_id0:j_id2', () => {
    const forms = extractRegisterForms(MPI_REGISTER_FCP_GET_WITH_NAV_HTML)
    expect(forms.map((form) => form.id)).toEqual(['j_id0:j_id2', 'j_id0:j_id30'])
    const nav = forms.find((form) => form.id === 'j_id0:j_id30')!
    expect(nav.action).toBe('/publicregister/PublicRegisterSearch')
    expect(nav.inputs).toEqual([{ name: 'j_id0:j_id30', value: 'j_id0:j_id30' }])

    const search = extractRegisterForm(MPI_REGISTER_FCP_GET_WITH_NAV_HTML)
    expect(search.action).toBe('/publicregister/PublicRegisterSearch')
    expect(findKeywordInputName(search.inputs)).toBe('j_id0:j_id2:searchParams:j_id7:j_id10:keyword')
    const byName = Object.fromEntries(search.inputs.map((input) => [input.name, input.value]))
    expect(byName['com.salesforce.visualforce.ViewState']).toBe('FCP-GET-VIEWSTATE')

    expect(extractPageViewStateInputs(MPI_REGISTER_FCP_LINKED_RESULTS_HTML)).toEqual([
      { name: 'com.salesforce.visualforce.ViewState', value: 'FCP-SEARCH-VIEWSTATE' },
      { name: 'com.salesforce.visualforce.ViewStateVersion', value: '202612300000000001' },
      { name: 'com.salesforce.visualforce.ViewStateMAC', value: 'FCP-SEARCH-VIEWSTATEMAC' },
    ])
  })

  it('parses the row site link from the first cell anchor onclick', () => {
    const cell = `<td class="dataCell"><a onclick="${ROW_ONCLICK}">MPI000631/1</a></td>`
    expect(parseRowSiteLink(cell)).toEqual({
      formId: 'j_id0:j_id30',
      params: [
        ['j_id0:j_id30:searchResults:j_id31:0:j_id41', 'j_id0:j_id30:searchResults:j_id31:0:j_id41'],
        ['paramSiteId', 'a1O6F00000CRngHUAT'],
      ],
    })
    expect(parseRowSiteLink('<a href="#">AKC001793/1</a>')).toBeNull()
    expect(parseRowSiteLink('AKC001793/1')).toBeNull()
    expect(
      parseRowSiteLink(
        `<a onclick="jsfcljs(document.getElementById('j_id0:j_id30'),'j_id0:j_id30:j_id41,j_id0:j_id30:j_id41','')">X</a>`,
      ),
    ).toBeNull()
  })

  it('aligns row site links with parsed FCP rows', () => {
    const rows = parseRegisterResults(MPI_REGISTER_FCP_LINKED_RESULTS_HTML, 'FOOD_CONTROL_PLAN')
    expect(rows.map((row) => row.registrationNumber)).toEqual(['MPI000631/1', 'MPI000631/2', 'MPI000631/3'])
    expect(rows.every((row) => row.expiryDate === null && row.expiresOn === null)).toBe(true)

    const links = parseRegisterRowSiteLinks(MPI_REGISTER_FCP_LINKED_RESULTS_HTML)
    expect(links).toHaveLength(3)
    expect(links.map((link) => link?.formId)).toEqual(['j_id0:j_id30', 'j_id0:j_id30', 'j_id0:j_id30'])
    expect(links.map((link) => link?.params.find(([name]) => name === 'paramSiteId')?.[1])).toEqual([
      'a1O6F00000CRngHUAT',
      'a1O6F00000CRngHUB',
      'a1O6F00000CRngHUC',
    ])
    expect(parseRegisterRowSiteLinks(MPI_REGISTER_FCP_RESULTS_HTML)).toEqual([null, null, null])
  })

  it('finds the parent Registration Number link on the site detail page', () => {
    expect(parseSiteDetailRegistrationLink(MPI_REGISTER_SITE_DETAIL_HTML, 'MPI000631')).toEqual({
      formId: 'j_id0:j_id2',
      params: [
        ['j_id0:j_id2:j_id32:j_id37', 'j_id0:j_id2:j_id32:j_id37'],
        ['paramSiteId', 'a1O6F00000CRngHUAT'],
      ],
    })
    expect(parseSiteDetailRegistrationLink(MPI_REGISTER_SITE_DETAIL_MISSING_LINK_HTML, 'MPI000631')).toBeNull()
    expect(parseSiteDetailRegistrationLink('', 'MPI000631')).toBeNull()

    const fallbackHtml = `<table><tr><td><a onclick="${ROW_ONCLICK}">MPI000631</a></td></tr></table>`
    expect(parseSiteDetailRegistrationLink(fallbackHtml, 'MPI000631')).toEqual({
      formId: 'j_id0:j_id30',
      params: [
        ['j_id0:j_id30:searchResults:j_id31:0:j_id41', 'j_id0:j_id30:searchResults:j_id31:0:j_id41'],
        ['paramSiteId', 'a1O6F00000CRngHUAT'],
      ],
    })
    expect(parseSiteDetailRegistrationLink(fallbackHtml, 'MPI999999')).toBeNull()
  })

  it('reads the Expiry Date cell from the registration detail page', () => {
    expect(parseRegistrationDetailExpiry(MPI_REGISTER_REGISTRATION_DETAIL_HTML)).toEqual({
      expiryDate: '7/08/2027',
      expiresOn: '2027-08-07',
    })
    expect(
      parseRegistrationDetailExpiry('<table><tr><th>Expiry Date</th><td>07/08/2027</td></tr></table>'),
    ).toEqual({ expiryDate: '07/08/2027', expiresOn: '2027-08-07' })
    expect(
      parseRegistrationDetailExpiry(
        '<table><tr><th>Expiry&nbsp;Date</th><td>&nbsp;7/08/2027&nbsp;</td></tr></table>',
      ),
    ).toEqual({ expiryDate: '7/08/2027', expiresOn: '2027-08-07' })
    expect(
      parseRegistrationDetailExpiry('<div><span>Expiry Date</span><span>7/08/2027</span></div>'),
    ).toEqual({ expiryDate: '7/08/2027', expiresOn: '2027-08-07' })
    expect(parseRegistrationDetailExpiry(MPI_REGISTER_REGISTRATION_DETAIL_INVALID_EXPIRY_HTML)).toBeNull()
    expect(parseRegistrationDetailExpiry(MPI_REGISTER_REGISTRATION_DETAIL_MISSING_EXPIRY_HTML)).toBeNull()
    expect(parseRegistrationDetailExpiry('<table><tr><th>Expiry Date</th><td></td></tr></table>')).toBeNull()
    expect(parseRegistrationDetailExpiry('')).toBeNull()
  })

  it('builds follow-up POST pairs with form inputs, page ViewState and pvp pairs only', () => {
    const formInputs = [
      { name: 'j_id0:j_id30', value: 'j_id0:j_id30' },
      { name: 'AJAXREQUEST', value: '_viewRoot' },
      { name: 'j_id0:j_id30', value: 'duplicate-ignored' },
    ]
    const pageHtml = [
      '<span id="ajax-view-state">',
      '<input type="hidden" name="com.salesforce.visualforce.ViewState" value="SEARCH-VS" />',
      '<input type="hidden" name="com.salesforce.visualforce.ViewStateVersion" value="2" />',
      '<input type="text" name="not-a-viewstate" value="x" />',
      '</span>',
    ].join('')
    const params: [string, string][] = [
      ['j_id0:j_id30:searchResults:j_id31:0:j_id41', 'j_id0:j_id30:searchResults:j_id31:0:j_id41'],
      ['paramSiteId', 'a1O6F00000CRngHUAT'],
    ]
    const pairs = buildFollowUpPostPairs(formInputs, pageHtml, params)
    expect(pairs).toEqual([
      ['j_id0:j_id30', 'j_id0:j_id30'],
      ['com.salesforce.visualforce.ViewState', 'SEARCH-VS'],
      ['com.salesforce.visualforce.ViewStateVersion', '2'],
      ...params,
    ])
    const body = registerPostBody(pairs)
    expect(body).toContain('j_id0%3Aj_id30=j_id0%3Aj_id30')
    expect(body).toContain('com.salesforce.visualforce.ViewState=SEARCH-VS')
    expect(body).toContain('paramSiteId=a1O6F00000CRngHUAT')
    expect(body).not.toContain('AJAXREQUEST')

    // An in-form ViewState is kept; only missing ViewState* names come from pageHtml.
    expect(
      buildFollowUpPostPairs(
        [{ name: 'com.salesforce.visualforce.ViewState', value: 'FORM-VS' }],
        '<input type="hidden" name="com.salesforce.visualforce.ViewState" value="PAGE-VS" />' +
          '<input type="hidden" name="com.salesforce.visualforce.ViewStateVersion" value="V2" />',
        [],
      ),
    ).toEqual([
      ['com.salesforce.visualforce.ViewState', 'FORM-VS'],
      ['com.salesforce.visualforce.ViewStateVersion', 'V2'],
    ])
  })
})
