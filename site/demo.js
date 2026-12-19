// Signs Dana in to one of three projects and shows which of them accepts the token.
import { checkToken, issueToken, makeProjects } from './tokens.js';

const DANA = { id: '7c1e5b09d2f84a36', email: 'dana@example.com' };
const projects = makeProjects();
const list = document.querySelector('#projects');
const rows = [...list.querySelectorAll('li')];
const parts = document.querySelectorAll('#token span');
const result = document.querySelector('#result');

async function signIn(index) {
  const token = await issueToken(projects[index], DANA);
  const accepted = await Promise.all(projects.map((project) => checkToken(token, project)));

  token.split('.').forEach((part, i) => { parts[i].textContent = part; });
  rows.forEach((row, i) => {
    row.classList.toggle('in', accepted[i]);
    row.querySelector('.verdict').textContent = accepted[i] ? 'Accepts the token' : 'Refuses the token';
  });
  list.style.setProperty('--at', index);
  result.textContent = `The ${rows[index].dataset.name} secret signed this token. `
    + 'The other two projects have secrets of their own, so they refuse it.';
}

rows.forEach((row, index) => row.querySelector('button').addEventListener('click', () => signIn(index)));
await signIn(0);
list.closest('.demo').classList.add('ready');
