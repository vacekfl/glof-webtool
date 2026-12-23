/* Light or dark. Follows the setting of the computer until the user switches with the
 * button. Loaded before the page is drawn, so that it never flashes in the other colours. */

(() => {
  const KEY = 'glof-webtool theme';
  const system = matchMedia('(prefers-color-scheme: dark)');
  const ofSystem = () => (system.matches ? 'dark' : 'light');
  const page = document.documentElement;

  function apply() {
    page.dataset.theme = localStorage.getItem(KEY) || ofSystem();
    dispatchEvent(new Event('theme'));
  }
  apply();
  system.addEventListener('change', apply);

  document.addEventListener('click', (event) => {
    if (!event.target.closest('#themeButton')) return;
    const wanted = page.dataset.theme === 'dark' ? 'light' : 'dark';
    if (wanted === ofSystem()) localStorage.removeItem(KEY);      // follow the computer again
    else localStorage.setItem(KEY, wanted);
    apply();
  });
})();
