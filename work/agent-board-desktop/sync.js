const form = document.querySelector('form');
const button = document.querySelector('button');
const status = document.querySelector('#status');
document.querySelector('#origin').value = new URLSearchParams(location.search).get('origin') ?? '';
form.addEventListener('submit', async event => {
  event.preventDefault();
  button.disabled = true;
  status.textContent = '正在配对…';
  const fields = new FormData(form);
  try {
    await window.lookoutSync.pair(fields.get('origin'), fields.get('code'));
    form.elements.code.value = '';
    status.textContent = '设备已配对。';
  } catch (error) {
    status.textContent = error.message.replace(/^Error invoking remote method.*?Error: /, '');
  } finally { button.disabled = false; }
});
