'use strict';
// Fail-closed redaction for logs and errors: the Gentle Shell web prefix (and any 64-hex token) becomes `<prefix>`.
function redactText(value, secrets = []) {
  let text = String(value);
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length > 0) text = text.split(secret).join('<prefix>');
  }
  return text.replace(/[0-9a-f]{64}/gi, '<prefix>');
}
module.exports = { redactText };
