/**
 * YAML front-matter for task briefings. Splitting the `---` block is ours; everything
 * inside it goes through the `yaml` package, so a hand-written construct we never emit
 * (nested map, quoted multiline, anchor) is understood instead of silently dropped.
 *
 * Writing goes through the YAML document, not a fresh serialization: comments and any
 * keys the CLI does not know survive a patch, the same way briefing prose does.
 */
import { isMap, parseDocument, stringify } from 'yaml';
import { die } from './errors.js';

const DELIMITER = '---';
const STRINGIFY_OPTIONS = { lineWidth: 0 };

function findDelimiters(content) {
  const opening = /^---\r?\n/.exec(content);
  if (!opening) return null;
  const bodyStart = opening[0].length;
  const closing = /^---[ \t]*\r?$/m.exec(content.slice(bodyStart));
  if (!closing) {
    return null;
  }
  return {
    yaml: content.slice(bodyStart, bodyStart + closing.index),
    bodyStart: bodyStart + closing.index + closing[0].length,
  };
}

function parseDocumentOrDie(yamlText) {
  const doc = parseDocument(yamlText, { prettyErrors: true });
  if (doc.errors.length > 0) {
    // Keep the headline only: the code frame prettyErrors appends is noise in a
    // doctor sweep, and the line number is already in it.
    const [headline] = doc.errors[0].message.split('\n');
    die(`Front-matter is not valid YAML: ${headline}`);
  }
  return doc;
}

function isEmptyValue(value) {
  return (
    value === null ||
    value === undefined ||
    value === '' ||
    (Array.isArray(value) && value.length === 0)
  );
}

/**
 * Returns { data, body, hasFrontMatter }. A file without front-matter parses as
 * `{ data: {}, body: content }` so callers can treat both shapes the same way.
 */
export function parseFrontMatter(content) {
  const found = findDelimiters(content);
  if (!found) {
    return { data: {}, body: content, hasFrontMatter: false };
  }

  const parsed = parseDocumentOrDie(found.yaml).toJS() ?? {};
  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    die('Front-matter must be a mapping of fields.');
  }

  return {
    data: parsed,
    body: content.slice(found.bodyStart).replace(/^(?:\r?\n)+/, ''),
    hasFrontMatter: true,
  };
}

export function parseTaskFrontMatter(content) {
  const result = parseFrontMatter(content);
  if (!result.hasFrontMatter) die('Task briefing requires a YAML front-matter block.');
  return result;
}

/**
 * Serializes in the given key order; `null`, `undefined` and empty lists are
 * dropped so an absent field never renders as an empty row.
 */
export function serializeFrontMatter(data) {
  const fields = Object.entries(data).filter(([, value]) => !isEmptyValue(value));
  if (fields.length === 0) {
    return `${DELIMITER}\n${DELIMITER}\n`;
  }
  return `${DELIMITER}\n${stringify(Object.fromEntries(fields), STRINGIFY_OPTIONS)}${DELIMITER}\n`;
}

/**
 * Replaces the front-matter block, or prepends one when the file has none. Fields set
 * to an empty value are deleted; fields only in the file (hand-written extras) stay.
 */
export function writeFrontMatter(content, data) {
  const found = findDelimiters(content);
  const body = content.slice(found ? found.bodyStart : 0).replace(/^(?:\r?\n)+/, '');

  if (!found) {
    return `${serializeFrontMatter(data)}\n${body}`;
  }

  const doc = parseDocumentOrDie(found.yaml);
  if (!isMap(doc.contents)) {
    return `${serializeFrontMatter(data)}\n${body}`;
  }

  for (const [key, value] of Object.entries(data)) {
    if (isEmptyValue(value)) {
      doc.delete(key);
    } else {
      doc.set(key, value);
    }
  }

  const rendered = doc.contents.items.length === 0 ? '' : doc.toString(STRINGIFY_OPTIONS);
  return `${DELIMITER}\n${rendered}${DELIMITER}\n\n${body}`;
}
