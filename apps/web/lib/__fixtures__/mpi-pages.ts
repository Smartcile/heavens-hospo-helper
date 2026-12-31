// Trimmed MPI page fixtures for #410.
//
// - MPI_REGISTER_* fixtures were captured 2026-12-17 from the live Salesforce
//   Visualforce public register GET forms and from a real "Tasti" search POST
//   (importer: 3 rows, FCP: 18 rows; trimmed to the first three rows). The
//   encrypted ViewState blobs and inline scripts are shortened, but the form
//   ids, action paths, field names, out-of-form ViewState span, submit input
//   and dataRow/dataCell structure match the live pages.
// - MPI_RECALLS_CHALLENGE_HTML is the live Incapsula challenge page that the
//   MPI recalls URL returned to a server fetch on 2026-12-17 (HTTP 200, no
//   recall markup). The list/empty fixtures are compact trimmed examples of
//   the public page contract (heading + recall anchors) because the real page
//   could not be captured server-side behind the challenge.
//
// Public data only — no personal information.

export const MPI_RECALLS_CHALLENGE_HTML = [
  '<html>',
  '<head>',
  '<META NAME="robots" CONTENT="noindex,nofollow">',
  '<script src="/_Incapsula_Resource?SWJIYLWA=5074a744e2e3d891814e9a2dace20bd4,719d34d31c8e3a6e6fffd425f7e032f3">',
  '</script>',
  '<body>',
  '</body></html>',
].join('\n')

export const MPI_RECALLS_LIST_HTML = [
  '<!doctype html>',
  '<html lang="en"><head><meta charset="utf-8"><title>Recalled food products | Ministry for Primary Industries</title></head>',
  '<body>',
  '<header><nav>',
  '<a href="/food-safety-home/food-recalls-and-complaints/">Food recalls and complaints</a>',
  '<a href="/food-safety-home/food-recalls-and-complaints/recalled-food-products">Recalled food products</a>',
  '<a href="/food-safety-home/food-recalls-and-complaints/recalled-food-products?page=2">Next</a>',
  '</nav></header>',
  '<main id="main-content">',
  '<h1>Recalled food products</h1>',
  '<h2>2026</h2>',
  '<ul class="recall-list">',
  '<li><a href="/food-safety-home/food-recalls-and-complaints/recalled-food-products/tasti-sesame-snack">Tasti &amp; Co sesame snack recalled due to undeclared allergen</a></li>',
  '<li><a href="/food-safety-home/food-recalls-and-complaints/recalled-food-products/chicken-breast">Chicken breast products recalled - Ministry for Primary Industries</a></li>',
  '</ul>',
  '<h2>2025</h2>',
  '<ul>',
  '<li><a href="https://www.mpi.govt.nz/food-safety-home/food-recalls-and-complaints/recalled-food-products/old-milk">Old milk recall</a></li>',
  '</ul>',
  '</main>',
  '<footer><a href="/about/contact">Contact us</a></footer>',
  '</body></html>',
].join('\n')

export const MPI_RECALLS_EMPTY_HTML = [
  '<!doctype html>',
  '<html lang="en"><head><title>Recalled food products | Ministry for Primary Industries</title></head>',
  '<body><main id="main-content">',
  '<h1>Recalled food products</h1>',
  '<p>There are currently no recalled food products listed.</p>',
  '</main></body></html>',
].join('\n')

export const MPI_REGISTER_IMPORTER_FORM_HTML = [
  '<!doctype html><html><body>',
  '<span id="ajax-view-state-page-container" style="display: none"><span id="ajax-view-state" style="display: none">',
  '<input type="hidden" id="com.salesforce.visualforce.ViewState" name="com.salesforce.visualforce.ViewState" value="IMP-VIEWSTATE" />',
  '<input type="hidden" id="com.salesforce.visualforce.ViewStateVersion" name="com.salesforce.visualforce.ViewStateVersion" value="202612152056450000" />',
  '<input type="hidden" id="com.salesforce.visualforce.ViewStateMAC" name="com.salesforce.visualforce.ViewStateMAC" value="IMP-VIEWSTATEMAC" />',
  '</span></span>',
  '<form id="j_id0:j_id2" name="j_id0:j_id2" method="post" action="/publicregister/FoodImporterSearch" enctype="application/x-www-form-urlencoded">',
  '<input type="hidden" name="j_id0:j_id2" value="j_id0:j_id2" />',
  '<input type="text" name="j_id0:j_id2:searchParams:searchcriteria:j_id10:keyword" value="" />',
  '<input type="submit" name="j_id0:j_id2:searchParams:j_id5:j_id6" value="Search" />',
  '</form>',
  '</body></html>',
].join('\n')

export const MPI_REGISTER_FCP_FORM_HTML = [
  '<!doctype html><html><body>',
  '<span id="ajax-view-state-page-container" style="display: none"><span id="ajax-view-state" style="display: none">',
  '<input type="hidden" id="com.salesforce.visualforce.ViewState" name="com.salesforce.visualforce.ViewState" value="FCP-VIEWSTATE" />',
  '<input type="hidden" id="com.salesforce.visualforce.ViewStateVersion" name="com.salesforce.visualforce.ViewStateVersion" value="202612152056450000" />',
  '<input type="hidden" id="com.salesforce.visualforce.ViewStateMAC" name="com.salesforce.visualforce.ViewStateMAC" value="FCP-VIEWSTATEMAC" />',
  '</span></span>',
  '<form id="j_id0:j_id2" name="j_id0:j_id2" method="post" action="/publicregister/PublicRegisterSearch" enctype="application/x-www-form-urlencoded">',
  '<input type="hidden" name="j_id0:j_id2" value="j_id0:j_id2" />',
  '<input type="text" name="j_id0:j_id2:searchParams:j_id7:j_id10:keyword" value="" />',
  '<input type="submit" name="j_id0:j_id2:searchParams:j_id4:j_id5" value="Search" />',
  '<select id="j_id0:j_id2:searchParams:j_id7:j_id12:RegistrationAuthority" name="j_id0:j_id2:searchParams:j_id7:j_id12:RegistrationAuthority" multiple="multiple" size="5">',
  '<option value="" selected="selected">Any Registration Authority</option>',
  '<option value="AsureQuality Limited">AsureQuality Limited</option>',
  '</select>',
  '<select id="j_id0:j_id2:searchParams:j_id7:j_id15:RegistrationType" name="j_id0:j_id2:searchParams:j_id7:j_id15:RegistrationType" multiple="multiple" size="5">',
  '<option value="" selected="selected">Any Registration Type</option>',
  '<option value="Template FCP">Template FCP</option>',
  '</select>',
  '<select id="j_id0:j_id2:searchParams:j_id7:j_id18:VerificationAgency" name="j_id0:j_id2:searchParams:j_id7:j_id18:VerificationAgency" multiple="multiple" size="5">',
  '<option value="" selected="selected">Any Verification Agency</option>',
  '<option value="AsureQuality Audit Services Limited">AsureQuality Audit Services Limited</option>',
  '</select>',
  '<select id="j_id0:j_id2:searchParams:j_id7:j_id21:Sector" name="j_id0:j_id2:searchParams:j_id7:j_id21:Sector" multiple="multiple" size="5">',
  '<option value="" selected="selected">Any Sector</option>',
  '<option value="Brewers, distillers, manufacturers of vinegar, alcoholic beverages, or malt extract">Brewers, distillers, manufacturers of vinegar, alcoholic beverages, or malt extract</option>',
  '</select>',
  '<select id="j_id0:j_id2:searchParams:j_id7:j_id24:ProductType" name="j_id0:j_id2:searchParams:j_id7:j_id24:ProductType" multiple="multiple" size="5">',
  '<option value="" selected="selected">Any Product Type</option>',
  '<option value="Animal fats">Animal fats</option>',
  '</select>',
  '<select id="j_id0:j_id2:searchParams:j_id7:j_id27:FCPTemplateType" name="j_id0:j_id2:searchParams:j_id7:j_id27:FCPTemplateType" multiple="multiple" size="5">',
  '<option value="" selected="selected">Any FCP Template</option>',
  '<option value="BIANZ-s40-0001">BIANZ-s40-0001</option>',
  '</select>',
  '</form>',
  '</body></html>',
].join('\n')

function resultRow(cells: string[], index: number): string {
  const cls = index % 2 === 0 ? 'dataRow even first' : 'dataRow odd'
  const tds = cells
    .map((cell, cellIndex) =>
      cellIndex === 0
        ? `<td class="dataCell"><a href="#">${cell}</a></td>`
        : `<td class="dataCell">${cell}</td>`,
    )
    .join('')
  return `<tr class="${cls}">${tds}</tr>`
}

function resultsTable(id: string, headers: string[], rows: string[][]): string {
  return [
    `<table class="list" id="${id}" border="0" cellpadding="0" cellspacing="0">`,
    '<thead><tr class="headerRow">',
    headers.map((header) => `<th class="headerRow" scope="col">${header}</th>`).join(''),
    '</tr></thead>',
    `<tbody id="${id}:tb">`,
    rows.map((cells, index) => resultRow(cells, index)).join(''),
    '</tbody></table>',
  ].join('\n')
}

export const MPI_REGISTER_IMPORTER_RESULTS_HTML = [
  '<div class="pbSubheader"><h3>Search Results</h3></div>',
  '<div class="pbSubsection"><table class="detailList"><tbody><tr><td class="data2Col first">',
  resultsTable(
    'j_id0:j_id16:searchResults:j_id17:searchResultsTable',
    ['Registration Number', 'Status', 'Expiry Date', 'Legal Name', 'Trading Name', 'NZBN', 'Physical Location', 'Town/City', 'Suspension Type'],
    [
      ['FIMP000345', 'Registered', '02/08/2027', 'Tasti Products Limited', '', '9429000002356', '753 Te Atatu Road Te Atatu Peninsula', 'Auckland', ''],
      ['FIMP011053', 'Registered', '08/01/2027', 'Tradetastic International Limited', '', '9429051764944', '80 Abbotts Ways Remuera', 'Auckland', ''],
      ['FIMP014160', 'Registered', '13/10/2027', 'Fantastic Foods Limited', '', '9429051364793', '35 Balgowan Terrace Conifer Grove', 'Auckland', ''],
    ],
  ),
  '</td></tr></tbody></table></div>',
].join('\n')

export const MPI_REGISTER_FCP_RESULTS_HTML = [
  '<div class="pbSubheader"><h3>Search Results</h3></div>',
  '<div class="pbSubsection"><table class="detailList"><tbody><tr><td class="data2Col first">',
  resultsTable(
    'j_id0:j_id30:searchResults:j_id31:searchResultsTable',
    ['Site Registration Number', 'Registration Type', 'FCP Template Type', 'Status', 'Legal Name', 'Trading Name', 'Physical Location', 'Town/City'],
    [
      ['AKC001793/1', 'Template FCP', 'MPI Issued Template (s.39)', 'Registered', 'Madaan Food Services Limited', 'Tasti Hut', '30 Fair Mall Otara', 'Auckland'],
      ["AKC009669/1", 'Template FCP', 'MPI Issued Template (s.39)', 'Registered', "Man O'War Vineyards Limited", "Man O' War Vineyard's Tasting Room", "725 Man O'War Bay Road Waiheke Island", 'Auckland'],
      ['AKC010053/1', 'NP Level 1', 'N/A', 'Registered', 'Tastie Distributors Limited', 'Tastie Distributors Limited', 'E2/35 Keeling Road Henderson', 'Auckland'],
    ],
  ),
  '</td></tr></tbody></table></div>',
].join('\n')

// Genuine empty search: the live Visualforce response still contains the
// Search Results wrapper and an empty `searchResultsTable` tbody.
export const MPI_REGISTER_EMPTY_RESULTS_HTML = [
  '<div class="pbSubheader"><h3>Search Results</h3></div>',
  '<div class="pbSubsection"><table class="detailList"><tbody><tr><td class="data2Col first">',
  '<table class="list" id="j_id0:j_id30:searchResults:j_id31:searchResultsTable" border="0" cellpadding="0" cellspacing="0">',
  '<thead><tr class="headerRow"><th class="headerRow" scope="col">Site Registration Number</th></tr></thead>',
  '<tbody id="j_id0:j_id30:searchResults:j_id31:searchResultsTable:tb"></tbody>',
  '</table>',
  '</td></tr></tbody></table></div>',
].join('\n')

// A 200 page after a markup change: neither dataRows nor the result table.
export const MPI_REGISTER_CHANGED_MARKUP_HTML = [
  '<!doctype html><html><head><title>MPI Public Register</title></head>',
  '<body><main><h1>Public Register</h1>',
  '<p>Search results are unavailable right now. Please try again later.</p>',
  '</main></body></html>',
].join('\n')

// ─── #660 FCP registration-detail chain ──────────────────────────────────────
// Trimmed live chain captured 2026-12-30 for keyword `BidFood`: the GET page
// has the search form plus navigation form `j_id0:j_id30`; search result rows
// link to each site detail through jsfcljs; the site detail's Registration
// Number link opens the registration detail with the Expiry Date.

export const MPI_REGISTER_FCP_GET_WITH_NAV_HTML = [
  '<!doctype html><html><body>',
  '<span id="ajax-view-state-page-container" style="display: none"><span id="ajax-view-state" style="display: none">',
  '<input type="hidden" id="com.salesforce.visualforce.ViewState" name="com.salesforce.visualforce.ViewState" value="FCP-GET-VIEWSTATE" />',
  '<input type="hidden" id="com.salesforce.visualforce.ViewStateVersion" name="com.salesforce.visualforce.ViewStateVersion" value="202612300000000000" />',
  '<input type="hidden" id="com.salesforce.visualforce.ViewStateMAC" name="com.salesforce.visualforce.ViewStateMAC" value="FCP-GET-VIEWSTATEMAC" />',
  '</span></span>',
  '<form id="j_id0:j_id2" name="j_id0:j_id2" method="post" action="/publicregister/PublicRegisterSearch" enctype="application/x-www-form-urlencoded">',
  '<input type="hidden" name="j_id0:j_id2" value="j_id0:j_id2" />',
  '<input type="text" name="j_id0:j_id2:searchParams:j_id7:j_id10:keyword" value="" />',
  '<input type="submit" name="j_id0:j_id2:searchParams:j_id4:j_id5" value="Search" />',
  '</form>',
  '<form id="j_id0:j_id30" name="j_id0:j_id30" method="post" action="/publicregister/PublicRegisterSearch" enctype="application/x-www-form-urlencoded">',
  '<input type="hidden" name="j_id0:j_id30" value="j_id0:j_id30" />',
  '</form>',
  '</body></html>',
].join('\n')

function fcpSiteLinkOnclick(rowIndex: number, siteId: string): string {
  const component = `j_id0:j_id30:searchResults:j_id31:${rowIndex}:j_id41`
  return `jsfcljs(document.getElementById('j_id0:j_id30'),'${component},${component},paramSiteId,${siteId}','')`
}

export const MPI_REGISTER_FCP_LINKED_RESULTS_HTML = [
  '<div class="pbSubheader"><h3>Search Results</h3></div>',
  '<div class="pbSubsection"><table class="detailList"><tbody><tr><td class="data2Col first">',
  '<span id="ajax-view-state" style="display: none">',
  '<input type="hidden" id="com.salesforce.visualforce.ViewState" name="com.salesforce.visualforce.ViewState" value="FCP-SEARCH-VIEWSTATE" />',
  '<input type="hidden" id="com.salesforce.visualforce.ViewStateVersion" name="com.salesforce.visualforce.ViewStateVersion" value="202612300000000001" />',
  '<input type="hidden" id="com.salesforce.visualforce.ViewStateMAC" name="com.salesforce.visualforce.ViewStateMAC" value="FCP-SEARCH-VIEWSTATEMAC" />',
  '</span>',
  '<table class="list" id="j_id0:j_id30:searchResults:j_id31:searchResultsTable" border="0" cellpadding="0" cellspacing="0">',
  '<thead><tr class="headerRow">',
  '<th class="headerRow" scope="col">Site Registration Number</th><th class="headerRow" scope="col">Registration Type</th><th class="headerRow" scope="col">FCP Template Type</th><th class="headerRow" scope="col">Status</th><th class="headerRow" scope="col">Legal Name</th><th class="headerRow" scope="col">Trading Name</th><th class="headerRow" scope="col">Physical Location</th><th class="headerRow" scope="col">Town/City</th>',
  '</tr></thead>',
  '<tbody id="j_id0:j_id30:searchResults:j_id31:searchResultsTable:tb">',
  `<tr class="dataRow even first"><td class="dataCell"><a onclick="${fcpSiteLinkOnclick(0, 'a1O6F00000CRngHUAT')}">MPI000631/1</a></td><td class="dataCell">Template FCP</td><td class="dataCell">MPI Issued Template (s.39)</td><td class="dataCell">Registered</td><td class="dataCell">Bidfood New Zealand Limited</td><td class="dataCell">Bidfood Foodservice Whangarei</td><td class="dataCell">Cnr Central Ave &amp; Porowini Ave</td><td class="dataCell">Whangarei</td></tr>`,
  `<tr class="dataRow odd"><td class="dataCell"><a onclick="${fcpSiteLinkOnclick(1, 'a1O6F00000CRngHUB')}">MPI000631/2</a></td><td class="dataCell">Template FCP</td><td class="dataCell">MPI Issued Template (s.39)</td><td class="dataCell">Registered</td><td class="dataCell">Bidfood New Zealand Limited</td><td class="dataCell">Bidfood Foodservice Auckland</td><td class="dataCell">1 Clearwater Cove</td><td class="dataCell">Auckland</td></tr>`,
  `<tr class="dataRow even first"><td class="dataCell"><a onclick="${fcpSiteLinkOnclick(2, 'a1O6F00000CRngHUC')}">MPI000631/3</a></td><td class="dataCell">Template FCP</td><td class="dataCell">MPI Issued Template (s.39)</td><td class="dataCell">Registered</td><td class="dataCell">Bidfood New Zealand Limited</td><td class="dataCell">Bidfood Foodservice Hamilton</td><td class="dataCell">5 Kaimiro Street</td><td class="dataCell">Hamilton</td></tr>`,
  '</tbody></table>',
  '</td></tr></tbody></table></div>',
].join('\n')

export const MPI_REGISTER_SITE_DETAIL_HTML = [
  '<!doctype html><html><body>',
  '<span id="ajax-view-state-page-container" style="display: none"><span id="ajax-view-state" style="display: none">',
  '<input type="hidden" id="com.salesforce.visualforce.ViewState" name="com.salesforce.visualforce.ViewState" value="SITE-VIEWSTATE" />',
  '<input type="hidden" id="com.salesforce.visualforce.ViewStateVersion" name="com.salesforce.visualforce.ViewStateVersion" value="202612300000000002" />',
  '<input type="hidden" id="com.salesforce.visualforce.ViewStateMAC" name="com.salesforce.visualforce.ViewStateMAC" value="SITE-VIEWSTATEMAC" />',
  '</span></span>',
  '<form id="j_id0:j_id2" name="j_id0:j_id2" method="post" action="/publicregister/PublicRegisterSiteDetails" enctype="application/x-www-form-urlencoded">',
  '<input type="hidden" name="j_id0:j_id2" value="j_id0:j_id2" />',
  '</form>',
  '<div class="pbSubsection"><h3>Risk Based Measure Details</h3>',
  '<table class="detailList"><tbody>',
  '<tr><th class="labelCol">Site Registration Number</th><td class="dataCol">MPI000631/1</td></tr>',
  "<tr><th class=\"labelCol\">Registration Number</th><td class=\"dataCol\"><a onclick=\"jsfcljs(document.getElementById('j_id0:j_id2'),'j_id0:j_id2:j_id32:j_id37,j_id0:j_id2:j_id32:j_id37,paramSiteId,a1O6F00000CRngHUAT','')\">MPI000631</a></td></tr>",
  '</tbody></table></div>',
  '</body></html>',
].join('\n')

export const MPI_REGISTER_SITE_DETAIL_MISSING_LINK_HTML = [
  '<!doctype html><html><body>',
  '<form id="j_id0:j_id2" name="j_id0:j_id2" method="post" action="/publicregister/PublicRegisterSiteDetails">',
  '<input type="hidden" name="j_id0:j_id2" value="j_id0:j_id2" />',
  '</form>',
  '<table class="detailList"><tbody>',
  '<tr><th class="labelCol">Site Registration Number</th><td class="dataCol">MPI000631/1</td></tr>',
  '</tbody></table>',
  '</body></html>',
].join('\n')

export const MPI_REGISTER_SITE_DETAIL_OFF_ORIGIN_FORM_HTML = MPI_REGISTER_SITE_DETAIL_HTML.replace(
  'action="/publicregister/PublicRegisterSiteDetails"',
  'action="https://evil.example/steal"',
)

export const MPI_REGISTER_REGISTRATION_DETAIL_HTML = [
  '<!doctype html><html><body>',
  '<div class="pbSubsection"><h3>Registration Details</h3>',
  '<table class="detailList"><tbody>',
  '<tr><th class="labelCol">Registration Date</th><td class="dataCol">7/08/2018</td></tr>',
  '<tr><th class="labelCol">Expiry Date</th><td class="dataCol">7/08/2027</td></tr>',
  '</tbody></table></div>',
  '</body></html>',
].join('\n')

export const MPI_REGISTER_REGISTRATION_DETAIL_INVALID_EXPIRY_HTML = [
  '<!doctype html><html><body>',
  '<table class="detailList"><tbody>',
  '<tr><th class="labelCol">Expiry Date</th><td class="dataCol">31/02/2027</td></tr>',
  '</tbody></table>',
  '</body></html>',
].join('\n')

export const MPI_REGISTER_REGISTRATION_DETAIL_MISSING_EXPIRY_HTML = [
  '<!doctype html><html><body>',
  '<table class="detailList"><tbody>',
  '<tr><th class="labelCol">Registration Date</th><td class="dataCol">7/08/2018</td></tr>',
  '</tbody></table>',
  '</body></html>',
].join('\n')
