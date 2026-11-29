// WebMCP origin trial token for https://twinbarrel.github.io (expires 2027-03-30).
// It was issued as a third-party token, which Chrome accepts only when a script served from
// the token's origin injects it; the same token in a static <meta> tag is rejected as WrongOrigin.
(function () {
  var m = document.createElement('meta');
  m.httpEquiv = 'origin-trial';
  m.content = 'AztIco8lATPk/asLodCMMJgs9iRGu2H8xI9dtZhBCrhNnxio9hMTI2BTwWriFle5IiOhaU6/kV1B4UuObufh3QUAAAB7eyJvcmlnaW4iOiJodHRwczovL3R3aW5iYXJyZWwuZ2l0aHViLmlvOjQ0MyIsImZlYXR1cmUiOiJXZWJNQ1AiLCJleHBpcnkiOjE4MDYzNjQ4MDAsImlzU3ViZG9tYWluIjp0cnVlLCJpc1RoaXJkUGFydHkiOnRydWV9';
  document.head.appendChild(m);
})();
