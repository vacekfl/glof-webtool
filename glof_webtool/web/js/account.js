/* Connection to Google Earth Engine: status in the top bar and the dialog. */

import {$, askJson, on, showError, tell} from './common.js';

let waiting = 0;      // timer while the Google page is open in another tab

function showProblem(problem) {
  const box = $('accountProblem');
  box.hidden = !problem;
  box.textContent = problem?.message || '';
  if (problem?.link) {
    box.append(' ', Object.assign(document.createElement('a'),
      {href: problem.link, target: '_blank', rel: 'noopener', textContent: 'Open the page that solves this'}));
  }
}

function show(status) {
  const {problem, project} = status;
  showProblem(problem);
  $('accountDot').className = 'dot ' + (problem ? 'bad' : 'good');
  $('accountText').textContent = problem ? 'Not connected' : 'Earth Engine: ' + project;
  const needsLogin = problem?.code === 'signin';
  $('signInState').textContent = needsLogin ? '' : 'You are signed in.';
  $('signIn').textContent = needsLogin ? 'Sign in with Google' : 'Use another account';
  $('signOut').hidden = !status.own_login;
  if (document.activeElement !== $('project')) $('project').value = project || $('project').value;
  $('dataFolder').textContent = status.data_folder;
  $('closeAccount').textContent = problem ? 'Later' : 'Close';
  tell('account', status);
  return !problem;
}

export async function checkAccount() {
  const status = await askJson('/api/account');
  if (!show(status) && !$('account').open) $('account').showModal();
  return status;
}

$('accountButton').onclick = () => $('account').showModal();
on('account problem', () => checkAccount().catch(showError));

// The sign-in runs in another tab. Look for the result when the user comes back.
$('signIn').onclick = () => {
  clearInterval(waiting);
  $('signInState').textContent = 'Waiting for the Google page…';
  const started = Date.now();
  waiting = setInterval(async () => {
    if (Date.now() - started > 15 * 60e3) clearInterval(waiting);
    if (document.hidden) return;
    const status = await askJson('/api/account').catch(() => null);
    if (status?.problem?.code === 'signin' || !status) return;
    clearInterval(waiting);
    show(status);
  }, 2000);
};

$('signOut').onclick = async () => {
  try { show(await askJson('/api/account/signout', {})); } catch (error) { showError(error); }
};

$('projectForm').onsubmit = async (event) => {
  event.preventDefault();
  const button = $('projectForm').querySelector('button');
  button.disabled = true;
  button.textContent = 'Checking…';
  try {
    if (show(await askJson('/api/account/project', {project: $('project').value.trim()}))) {
      $('account').close();
    }
  } catch (error) {
    showProblem(error);
  } finally {
    button.disabled = false;
    button.textContent = 'Connect';
  }
};
