// Static upstream fixtures for feedback connector parser tests (#539). No live
// network and no real customer data — these mirror the public shapes the
// parsers recognise.

export const DISHCULT_PAGE_URL = 'https://dishcult.com/restaurant/akarana/reviews'

export const DISHCULT_JSON_FIXTURE = JSON.stringify({
  restaurant: { name: 'Akarana Eatery' },
  reviews: [
    {
      id: 'dc-101',
      author: { name: 'Jane Doe' },
      rating: '4.5',
      ratingScale: 5,
      createdAt: '2026-12-01T10:00:00Z',
      body: 'Lovely view and fresh fish.',
      url: 'https://dishcult.com/restaurant/akarana/reviews/101',
      ratings: { food: 4.5, service: 5, ambience: 4 },
    },
    {
      id: 'dc-102',
      reviewer: 'Bob Smith',
      score: 8,
      maxRating: 10,
      date: '2026-11-30',
      text: 'Great service',
    },
  ],
})

export const DISHCULT_JSON_MISSING_FIELDS_FIXTURE = JSON.stringify({
  reviews: [
    { id: 'dc-no-date', author: 'No Date', rating: 4, text: 'No date supplied' },
    { id: 'dc-empty', author: 'Empty', rating: 5, date: '2026-12-01', text: '   ' },
    { id: 'dc-empty-no-rating', author: 'Empty No Rating', date: '2026-12-01', text: '   ' },
    { id: 'dc-ok', author: 'Okay', rating: 4, date: '2026-12-02', text: 'This one is valid' },
  ],
})

export const DISHCULT_JSON_FALLBACK_KEY_FIXTURE = JSON.stringify({
  reviews: [
    {
      author: 'No Id',
      rating: 5,
      date: '2026-12-03',
      text: 'No external id here',
      url: 'https://dishcult.com/restaurant/akarana/reviews/no-id',
    },
  ],
})

export const DISHCULT_JSON_EMPTY_FIXTURE = JSON.stringify({ reviews: [] })

export const DISHCULT_MICRODATA_FIXTURE = `
<html><body>
  <div itemprop="review" itemscope data-review-id="dc-html-1">
    <span itemprop="author">Alice</span>
    <meta itemprop="ratingValue" content="5" />
    <meta itemprop="bestRating" content="5" />
    <meta itemprop="datePublished" content="2026-12-02" />
    <div itemprop="reviewBody">Awesome dinner</div>
  </div>
</body></html>`

export const DISHCULT_CHALLENGE_FIXTURE = `<!doctype html><html><head><title>Just a moment...</title></head>
<body><p>Checking your browser before accessing dishcult.com. Please complete the CAPTCHA.</p></body></html>`

export const DISHCULT_LAYOUT_FIXTURE = `<!doctype html><html><body><h1>DishCult</h1><p>Nothing here matches.</p></body></html>`

export const GOOGLE_PAGE_URL = 'https://www.google.com/maps/place/Akarana+Eatery'

export const GOOGLE_HTML_FIXTURE = `<!doctype html><html><body>
  <div data-review-id="ChdD123" class="jftiEf">
    <div class="d4r55">Mere Tane</div>
    <span class="kvMYJc" aria-label="5 stars"></span>
    <span class="rsqaWe">2026-12-01</span>
    <span class="wiI7pd">Beautiful evening, amazing kai.</span>
  </div>
  <div data-review-id="ChdD456" class="jftiEf">
    <div class="d4r55">Sam Lee</div>
    <span aria-label="4 of 5 stars"></span>
    <span class="rsqaWe">Reviewed 2 December 2026</span>
    <span class="wiI7pd">Slow service but good food.</span>
  </div>
  <div data-review-id="ChdD789" class="jftiEf">
    <div class="d4r55">Relative Date</div>
    <span aria-label="3 stars"></span>
    <span class="rsqaWe">2 weeks ago</span>
    <span class="wiI7pd">No absolute date here.</span>
  </div>
</body></html>`

export const GOOGLE_HTML_RATING_ONLY_FIXTURE = `<!doctype html><html><body>
  <div data-review-id="ChdR100" class="jftiEf">
    <div class="d4r55">Star Only</div>
    <span class="kvMYJc" aria-label="4 stars"></span>
    <span class="rsqaWe">2026-12-10</span>
  </div>
  <div data-review-id="ChdR200" class="jftiEf">
    <div class="d4r55">No Rating No Text</div>
    <span class="rsqaWe">2026-12-10</span>
  </div>
</body></html>`

export const GOOGLE_JSONLD_FIXTURE = `<!doctype html><html><head>
<script type="application/ld+json">
{"@context":"https://schema.org","@type":"Restaurant","name":"Akarana","review":[
  {"@type":"Review","author":{"name":"Lee"},"reviewRating":{"ratingValue":4.5,"bestRating":5},"datePublished":"2026-12-03","reviewBody":"Fantastic night"},
  {"@type":"Review","author":{"name":"Jo"},"reviewRating":{"ratingValue":"8/10"},"datePublished":"2026-12-04","reviewBody":"Ten point score"}
]}
</script></head><body></body></html>`

export const GOOGLE_CONSENT_FIXTURE = `<!doctype html><html><head><title>Before you continue to Google</title></head>
<body><form action="https://consent.google.com/save"><p>We use cookies and data to deliver our services.</p></form></body></html>`

export const GOOGLE_JS_SHELL_FIXTURE = `<!doctype html><html><body>
<script>window.APP_INITIALIZATION_STATE = [[]];</script>
<div id="maps">Loading map...</div>
</body></html>`

export const TRIPADVISOR_PAGE_URL =
  'https://www.tripadvisor.co.nz/Restaurant_Review-g123-d456-Reviews-Akarana-Auckland.html'

export const TRIPADVISOR_HTML_FIXTURE = `<!doctype html><html><body>
  <div data-reviewid="ta-1" class="review-card">
    <a class="username" href="/Profile">Aroha</a>
    <span class="ui_bubble_rating bubble_45"></span>
    <span class="ratingDate">Reviewed 5 December 2026</span>
    <span class="noQuotes">Lovely dinner</span>
    <p class="partial_entry">Lovely dinner and great service.</p>
  </div>
  <div data-reviewid="ta-2" class="review-card">
    <a class="username" href="/Profile">Ben</a>
    <span class="ui_bubble_rating bubble_40"></span>
    <span class="ratingDate" title="2026-12-06">Reviewed 6 December 2026</span>
    <p class="partial_entry">Okay but noisy.</p>
  </div>
  <div data-reviewid="ta-3" class="review-card">
    <a class="username" href="/Profile">No Date</a>
    <span class="ui_bubble_rating bubble_50"></span>
    <p class="partial_entry">Missing date should be skipped.</p>
  </div>
</body></html>`

export const TRIPADVISOR_HTML_RATING_ONLY_FIXTURE = `<!doctype html><html><body>
  <div data-reviewid="ta-star" class="review-card">
    <a class="username" href="/Profile">Star Reviewer</a>
    <span class="ui_bubble_rating bubble_45"></span>
    <span class="ratingDate" title="2026-12-10">Reviewed 10 December 2026</span>
  </div>
</body></html>`

export const TRIPADVISOR_JSONLD_10_POINT_FIXTURE = `<!doctype html><html><head>
<script type="application/ld+json">
{"@context":"https://schema.org","@type":"Review","author":{"name":"Cara"},"reviewRating":{"ratingValue":8.5},"datePublished":"2026-12-07","reviewBody":"Great visit"}
</script></head><body></body></html>`

export const TRIPADVISOR_JSONLD_5_POINT_FIXTURE = `<!doctype html><html><head>
<script type="application/ld+json">
{"@context":"https://schema.org","@type":"Review","author":{"name":"Dan"},"reviewRating":{"ratingValue":4,"bestRating":5},"datePublished":"2026-12-08","reviewBody":"Nice place"}
</script></head><body></body></html>`

export const TRIPADVISOR_BLOCKED_FIXTURE = `<!doctype html><html><head><title>Access Denied</title></head>
<body><h1>Access Denied</h1><p>errors.edgesuite.net - you don't have permission to access this page.</p></body></html>`

export const TRIPADVISOR_LAYOUT_FIXTURE = `<!doctype html><html><body><div id="taplc_prodpda"></div><p>Property shell without review cards.</p></body></html>`
