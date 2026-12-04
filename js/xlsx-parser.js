// ============================================================================
// xlsx-parser.js — Client-Side TrackerUI .xlsx Workbook Parser & Aggregator
// ============================================================================
(() => {
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  const VIEW_ONLY_NAME_RE = /(\(|\[|\b|[-_])view[\s_-]*only(\)|\]|\b|[-_])/i;
  const VIEW_ONLY_STRIP_RE = /(?:\s*[\(\[]\s*view[\s_-]*only\s*[\)\]]|\s*[-_]\s*view[\s_-]*only|\bview[\s_-]*only\b)/gi;

  const GENERIC_DIR_RE = /^(_?view[\s_-]*only(?:[\s_-]*json)?|agents?|trackers?|active|current|workbooks?|monthly|weekly|daily|spreadsheets?|excel|files|templates?|testing|tests?|samples?|shared|team(?:\s*root)?|default\s*agent|supervisor|archive|backups?|exports?|downloads?|documents?|desktop|projects?|trackerui|ledgerui|\d{4})$/i;
  const GENERIC_TRACKER_PREFIX_RE = /^(?:agent|bidder\s*support|daily|monthly|weekly|tracker|template|master|team|department|dept(?:\s*\d+)?|supervisor|ledger(?:ui)?|escalations?|arbitration|titles?|billing|support|queue|shared|sample|test(?:ing)?|backup|make\s+a\s+copy|workbook|sheet\d*|unnamed(?:\s+agent)?)$/i;
  const GENERIC_OWNER_PHRASE_RE = /(?:^|\b)(?:bidder\s+support|daily\s+tracker|monthly\s+tracker|weekly\s+tracker|dept\s+tracker|support\s+tracker|master\s+accounts|validation\s+lists|make\s+a\s+copy)(?:\b|$)/i;
  const GENERIC_OWNER_SUFFIX_RE = /\b(?:tracker|dept|department|workbook|template|ledger|backups?|testing|samples?)$/i;
  const PLACEHOLDER_AGENT_RE = /^(?:unnamed(?:\s+agent)?|default(?:\s+agent)?|agent(?:\s+name)?|your\s+name|enter\s+name|unknown|none|n\/a|null|undefined|template|tracker|tbd)$/i;
  const MONTH_YEAR_RE = /^(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)([\s_-]+\d{2,4})?$/i;

  function isValidConfiguredAgentName(raw) {
    const s = String(raw || '').replace(/\s+/g, ' ').trim();
    return Boolean(s && !PLACEHOLDER_AGENT_RE.test(s));
  }

  function isCompletedStatus(status) {
    return /^(complete|completed|closed|done|resolved)$/i.test(String(status || '').trim());
  }

  function parseRecordDateMs(dateStr) {
    const raw = String(dateStr || '').trim();
    if (!raw) return 0;
    let m = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
    if (m) {
      let y = parseInt(m[3], 10);
      if (m[3].length === 2) y += y >= 70 ? 1900 : 2000;
      return Date.UTC(y, parseInt(m[1], 10) - 1, parseInt(m[2], 10));
    }
    m = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
    if (m) {
      return Date.UTC(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10));
    }
    const parsed = Date.parse(raw);
    return Number.isNaN(parsed) ? 0 : parsed;
  }

  function toDateKeyYyyyMmDd(dateStr) {
    const raw = String(dateStr || '').trim();
    if (!raw) return '';
    let m = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
    if (m) {
      let y = parseInt(m[3], 10);
      if (m[3].length === 2) y += y >= 70 ? 1900 : 2000;
      const mo = parseInt(m[1], 10);
      const da = parseInt(m[2], 10);
      if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
        return `${y}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}`;
      }
      return '';
    }
    m = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (m) {
      return `${m[1]}-${String(parseInt(m[2], 10)).padStart(2, '0')}-${String(parseInt(m[3], 10)).padStart(2, '0')}`;
    }
    const ms = Date.parse(raw);
    if (!Number.isFinite(ms)) return '';
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function formatDateKeyMmDdYyyy(yyyyMmDd) {
    const m = String(yyyyMmDd || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? `${m[2]}-${m[3]}-${m[1]}` : String(yyyyMmDd || '');
  }

  function formatUniformTimestamp(dateInput = new Date(), overrideDateTab = '') {
    const dt = dateInput instanceof Date ? dateInput : new Date(dateInput || Date.now());
    const validDt = Number.isNaN(dt.getTime()) ? new Date() : dt;
    let mm = String(validDt.getMonth() + 1).padStart(2, '0');
    let dd = String(validDt.getDate()).padStart(2, '0');
    let yyyy = String(validDt.getFullYear());

    if (overrideDateTab) {
      const tabM = String(overrideDateTab).trim().match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
      if (tabM) {
        mm = String(parseInt(tabM[1], 10)).padStart(2, '0');
        dd = String(parseInt(tabM[2], 10)).padStart(2, '0');
        let yNum = parseInt(tabM[3], 10);
        if (tabM[3].length === 2) yNum += yNum >= 70 ? 1900 : 2000;
        yyyy = String(yNum);
      }
    }

    const h24 = validDt.getHours();
    const ampm = h24 >= 12 ? 'PM' : 'AM';
    const h12 = h24 % 12 || 12;
    return `${mm}-${dd}-${yyyy} ${String(h12).padStart(2, '0')}:${String(validDt.getMinutes()).padStart(2, '0')} ${ampm}`;
  }

  function normalizeUniformClockTime(rawRest) {
    const s = String(rawRest || '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    const m12 = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]M)$/i);
    if (m12) {
      const h = Math.max(1, Math.min(12, parseInt(m12[1], 10)));
      const min = String(Math.max(0, Math.min(59, parseInt(m12[2], 10)))).padStart(2, '0');
      return `${String(h).padStart(2, '0')}:${min} ${m12[3].toUpperCase()}`;
    }
    const m24 = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
    if (m24) {
      const h24 = Math.max(0, Math.min(23, parseInt(m24[1], 10)));
      const min = String(Math.max(0, Math.min(59, parseInt(m24[2], 10)))).padStart(2, '0');
      const ampm = h24 >= 12 ? 'PM' : 'AM';
      const h12 = h24 % 12 || 12;
      return `${String(h12).padStart(2, '0')}:${min} ${ampm}`;
    }
    return '';
  }

  function parseUniformNoteLine(rawLine) {
    let working = String(rawLine || '').trim();
    if (!working || working === '—') return null;

    let bestStamp = null;
    let guard = 0;
    while (guard < 4) {
      guard++;
      const bracketM = working.match(/^\[([^\]]+)\]\s*(.*)$/);
      if (!bracketM) break;
      const inside = bracketM[1].trim();
      const remainder = bracketM[2].trim();
      let normDate = '';
      let normTime = '';

      const usM = inside.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})(?:\s+(.*))?$/);
      if (usM) {
        let y = parseInt(usM[3], 10);
        if (usM[3].length === 2) y += y >= 70 ? 1900 : 2000;
        const mo = parseInt(usM[1], 10);
        const da = parseInt(usM[2], 10);
        if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
          normDate = `${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}-${y}`;
          normTime = normalizeUniformClockTime(usM[4] || '');
        }
      } else {
        const isoM = inside.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s]+(.*))?$/);
        if (isoM) {
          const parsedMs = Date.parse(inside);
          if (Number.isFinite(parsedMs) && /T|\d:\d/.test(inside)) {
            const formatted = formatUniformTimestamp(new Date(parsedMs));
            const [dPart, ...tParts] = formatted.split(' ');
            normDate = dPart;
            normTime = tParts.join(' ');
          } else {
            normDate = `${String(parseInt(isoM[2], 10)).padStart(2, '0')}-${String(parseInt(isoM[3], 10)).padStart(2, '0')}-${isoM[1]}`;
            normTime = normalizeUniformClockTime((isoM[4] || '').replace(/Z$/i, ''));
          }
        }
      }

      if (!normDate) break;
      if (!bestStamp || normTime || !bestStamp.normTime) {
        bestStamp = { normDate, normTime };
      }
      working = remainder;
    }

    const coreText = working.trim();
    if (!coreText) return null;
    const normCore = coreText.toLowerCase().replace(/\s+/g, ' ').trim();
    const canonicalStamp = bestStamp
      ? (bestStamp.normTime ? `${bestStamp.normDate} ${bestStamp.normTime}` : bestStamp.normDate)
      : '';
    return {
      hasExplicitStamp: Boolean(bestStamp),
      normDate: bestStamp ? bestStamp.normDate : null,
      normTime: bestStamp ? bestStamp.normTime : '',
      hasTime: Boolean(bestStamp && bestStamp.normTime),
      canonicalStamp,
      coreText,
      normCore
    };
  }

  function normalizeNoteTimestampLine(rawLine, dateLabel = '') {
    const parsed = parseUniformNoteLine(rawLine);
    if (!parsed) return '';
    if (parsed.hasExplicitStamp) {
      return `[${parsed.canonicalStamp}] ${parsed.coreText}`;
    }
    const normDate = formatDateKeyMmDdYyyy(toDateKeyYyyyMmDd(dateLabel)) || String(dateLabel || '').trim();
    return normDate ? `[${normDate}] ${parsed.coreText}` : parsed.coreText;
  }

  const SKIP_SHEET_RE = /^(trackerconfig|scratch|scratchpad|scratch\s*sheet|notes|summary|dashboard|kpi|overview|template|instructions|config|settings|meta|lookup|lookups|lists|dropdowns|validation(\s*lists?)?|master\s*accounts?|reference(\s*data)?|agent\s*breakdown|kpi\s*&\s*category\s*summary)$/i;

  const MONTH_MAP = {
    jan: 1, january: 1,
    feb: 2, february: 2,
    mar: 3, march: 3,
    apr: 4, april: 4,
    may: 5,
    jun: 6, june: 6,
    jul: 7, july: 7,
    aug: 8, august: 8,
    sep: 9, sept: 9, september: 9,
    oct: 10, october: 10,
    nov: 11, november: 11,
    dec: 12, december: 12
  };

  const HEADER_PATTERNS = {
    subject: /^(?:email(?:\/call)?\s*subject(?:\s*sent)?|inbound\s*subject|lkq\s*email\s*subject|call\s*subject|subject|title|request(?:\s*subject)?|summary|description)$/i,
    ticketNumber: /^(?:ticket|case)(?:\s*(?:#|number|no\.?|num|id))?$/i,
    brokerName: /^(?:broker|client|customer)(?:\s*name)?$/i,
    masterNumber: /^(?:broker\s*)?master(?:\s*(?:#|number|no\.?|num|id))?$/i,
    bidderNumber: /^(?:(?:broker\s*)?bidder|member|buyer)(?:\s*(?:#|number|no\.?|num|id))?$/i,
    requestedAction: /^(?:requested\s*action|action\s*requested|action|request\s*type|task)$/i,
    actionCategory: /^(?:action\s*)?category$|^type$/i,
    yardNumber: /^(?:yard(?:\s*(?:#|number|no\.?|num|location))?|location)$/i,
    lotNumbers: /^(?:lot(?:\s*(?:#|s|#s|number|numbers|no\.?|num))?|item\s*(?:#|number|numbers|s)?)$/i,
    notes: /^(?:action\s*(?:taken\s*[\/&-]\s*)?notes?|action\s*taken|notes?(?:\s*[\/&-]\s*comments?)?|comments?|updates?|remarks?)$/i,
    status: /^(?:status|current\s*status|request\s*status|ticket\s*status)$/i,
    trackingUuid: /^(?:tracking(?:\s*(?:id|uuid|#))?|uuid|record\s*(?:id|uuid))$/i,
    parentTrackingUuid: /^parent(?:\s*tracking)?(?:\s*(?:id|uuid))?$/i,
    agentName: /^(?:agent(?:\s*name)?|assignee|owner)$/i,
    firstSeenDate: /^first\s*seen|^created(?:\s*date)?$/i,
    lastSeenDate: /^last\s*seen|^updated(?:\s*date)?$/i,
    overdue: /^overdue$/i
  };

  function slugify(str, maxLen = 64) {
    return String(str || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, maxLen)
      .replace(/-+$/g, '');
  }

  function isViewOnlyFileName(fileName) {
    return VIEW_ONLY_NAME_RE.test(String(fileName || ''));
  }

  function stripExtension(fileName) {
    return String(fileName || '').replace(/\.xlsx?$/i, '');
  }

  function normalizeWorkbookSlug(fileName) {
    const stem = stripExtension(fileName).replace(VIEW_ONLY_STRIP_RE, ' ').trim();
    return slugify(stem || stripExtension(fileName) || 'workbook', 64) || 'workbook';
  }

  function normalizeAgentSlug(agentName) {
    return slugify(agentName || '', 48) || 'unnamed-agent';
  }

  function stripAgentPrefixFromSlug(workbookSlug, agentSlug) {
    const wb = String(workbookSlug || '');
    const ag = String(agentSlug || '');
    if (!ag || ag === 'unnamed-agent') return wb;
    if (wb === ag || wb === `${ag}s` || wb === `${ag}es`) return 'workbook';
    if (wb.startsWith(`${ag}-`)) return wb.slice(ag.length + 1) || 'workbook';
    if (wb.startsWith(`${ag}s-`)) return wb.slice(ag.length + 2) || 'workbook';
    if (wb.startsWith(`${ag}es-`)) return wb.slice(ag.length + 3) || 'workbook';
    return wb;
  }

  function cleanPossessiveOwnerName(raw) {
    let s = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    s = s.replace(/\s+(?:daily|monthly|weekly|bidder\s+support|support|team)?\s*(?:tracker|sheet|workbook|log)s?$/i, '').trim();
    s = s
      .replace(/([A-Za-z0-9])['\u2019]s(?=\s|$)/gi, '$1')
      .replace(/([A-Za-z0-9]s)['\u2019](?=\s|$)/gi, '$1')
      .replace(/^[\s.,-]+|[\s.,-]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    return s;
  }

  function areSameAgentIdentity(nameA, nameB) {
    const slugA = normalizeAgentSlug(nameA);
    const slugB = normalizeAgentSlug(nameB);
    if (!slugA || !slugB || slugA === 'unnamed-agent' || slugB === 'unnamed-agent') return false;
    if (slugA === slugB) return true;

    const wordsA = slugA.split('-').filter(Boolean);
    const wordsB = slugB.split('-').filter(Boolean);

    const sameStemOrPossessive = (w1, w2) => {
      if (!w1 || !w2) return false;
      if (w1 === w2) return true;
      const shorter = w1.length <= w2.length ? w1 : w2;
      if (shorter.length < 3) return false;
      return `${w1}s` === w2 || `${w2}s` === w1 || `${w1}es` === w2 || `${w2}es` === w1;
    };

    if (wordsA.length === 1 && wordsB.length === 1) {
      return sameStemOrPossessive(wordsA[0], wordsB[0]);
    }
    if (wordsA.length === 1 && wordsB.length >= 2 && wordsA[0].length >= 3) {
      return sameStemOrPossessive(wordsA[0], wordsB[0]);
    }
    if (wordsB.length === 1 && wordsA.length >= 2 && wordsB[0].length >= 3) {
      return sameStemOrPossessive(wordsB[0], wordsA[0]);
    }
    return false;
  }

  function extractCellText(val) {
    if (val === null || val === undefined) return '';
    if (val instanceof Date) {
      if (isNaN(val.getTime())) return '';
      const mm = String(val.getUTCMonth() + 1).padStart(2, '0');
      const dd = String(val.getUTCDate()).padStart(2, '0');
      const yyyy = val.getUTCFullYear();
      return `${mm}-${dd}-${yyyy}`;
    }
    if (typeof val === 'object') {
      if (Array.isArray(val.richText)) {
        return val.richText.map((part) => (part && part.text ? String(part.text) : '')).join('').trim();
      }
      if ('formula' in val || 'sharedFormula' in val) {
        return 'result' in val ? extractCellText(val.result) : '';
      }
      if ('text' in val || 'hyperlink' in val) {
        return String(val.text || val.hyperlink || '').trim();
      }
      if ('error' in val) {
        return '';
      }
      return '';
    }
    const str = String(val).trim();
    return str === '[object Object]' ? '' : str;
  }

  function stableHashId(input) {
    const str = String(input || '');
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 ^= ch;
      h1 = Math.imul(h1, 0x01000193) >>> 0;
      h2 ^= ch + (i & 0xff);
      h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
    }
    return `xlsx-rec-${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
  }

  function formatMmDdYyyy(month, day, year) {
    const mm = String(month).padStart(2, '0');
    const dd = String(day).padStart(2, '0');
    const yyyy = String(year);
    return `${mm}-${dd}-${yyyy}`;
  }

  function parseSheetDate(sheetName, fallbackYear = new Date().getFullYear()) {
    const raw = String(sheetName || '').trim();
    if (!raw) return null;

    // YYYY-MM-DD (or / _ .)
    let m = raw.match(/^(\d{4})[-_./](\d{1,2})[-_./](\d{1,2})$/);
    if (m) {
      const y = parseInt(m[1], 10);
      const mo = parseInt(m[2], 10);
      const d = parseInt(m[3], 10);
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
        return { dateStr: formatMmDdYyyy(mo, d, y), sortKey: Date.UTC(y, mo - 1, d) };
      }
    }

    // MM-DD-YYYY or MM-DD-YY (supports - _ . /)
    m = raw.match(/^(\d{1,2})[-_./](\d{1,2})[-_./](\d{2}|\d{4})$/);
    if (m) {
      const mo = parseInt(m[1], 10);
      const d = parseInt(m[2], 10);
      let y = parseInt(m[3], 10);
      if (m[3].length === 2) y += y >= 70 ? 1900 : 2000;
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
        return { dateStr: formatMmDdYyyy(mo, d, y), sortKey: Date.UTC(y, mo - 1, d) };
      }
    }

    // MM-DD (no year)
    m = raw.match(/^(\d{1,2})[-_./](\d{1,2})$/);
    if (m) {
      const mo = parseInt(m[1], 10);
      const d = parseInt(m[2], 10);
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
        return { dateStr: formatMmDdYyyy(mo, d, fallbackYear), sortKey: Date.UTC(fallbackYear, mo - 1, d) };
      }
    }

    // MMM DD[, YYYY]
    m = raw.match(/^([A-Za-z]+)\s+(\d{1,2})(?:,?\s+(\d{2,4}))?$/);
    if (m) {
      const mo = MONTH_MAP[m[1].toLowerCase()];
      const d = parseInt(m[2], 10);
      let y = m[3] ? parseInt(m[3], 10) : fallbackYear;
      if (m[3] && m[3].length === 2) y += y >= 70 ? 1900 : 2000;
      if (mo && d >= 1 && d <= 31) {
        return { dateStr: formatMmDdYyyy(mo, d, y), sortKey: Date.UTC(y, mo - 1, d) };
      }
    }

    return null;
  }

  function fnv1aHash32(str, seed = 0x811c9dc5) {
    let h = seed >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  }

  function deterministicAgentUuid(agentName) {
    const key = slugify(agentName || '', 64) || 'unnamed-agent';
    const base = `trackerui-agent-owner::${key}`;
    const h1 = fnv1aHash32(`${base}#1`, 0x811c9dc5);
    const h2 = fnv1aHash32(`${base}#2`, 0x9e3779b1);
    const h3 = fnv1aHash32(`${base}#3`, 0x85ebca6b);
    const h4 = fnv1aHash32(`${base}#4`, 0xc2b2ae35);
    const p1 = h1.toString(16).padStart(8, '0');
    const p2 = (h2 >>> 16).toString(16).padStart(4, '0');
    const p3 = (0x4000 | (h2 & 0x0fff)).toString(16).padStart(4, '0');
    const p4 = (0x8000 | (h3 & 0x3fff)).toString(16).padStart(4, '0');
    const p5 = (h3 >>> 16).toString(16).padStart(4, '0') + h4.toString(16).padStart(8, '0');
    return `${p1}-${p2}-${p3}-${p4}-${p5}`.toLowerCase();
  }

  function isLikelyExplicitOwnerLabel(rawLabel) {
    const clean = String(rawLabel || '').replace(/\s+/g, ' ').trim();
    if (!clean || clean.length < 2 || clean.length > 64) return false;
    if (!/[a-z]/i.test(clean)) return false;
    if (/^\d{1,4}[-_/]\d{1,4}/.test(clean)) return false;
    if (GENERIC_TRACKER_PREFIX_RE.test(clean)) return false;
    if (GENERIC_OWNER_PHRASE_RE.test(clean)) return false;
    if (GENERIC_OWNER_SUFFIX_RE.test(clean)) return false;
    if (MONTH_YEAR_RE.test(clean)) return false;
    const words = clean.split(/\s+/).filter(Boolean);
    if (words.length > 4) return false;
    if (words.every((w) => GENERIC_TRACKER_PREFIX_RE.test(w))) return false;
    return true;
  }

  function inferExplicitAgentFromFileName(fileName) {
    const cleanedStem = stripExtension(fileName)
      .replace(VIEW_ONLY_STRIP_RE, ' ')
      .replace(/^copy\s+of\s+/i, '')
      .replace(/\s*\(\d+\)\s*$/, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleanedStem) return '';

    const parts = cleanedStem.split(/\s+[-–—]\s+/);
    if (parts.length > 1) {
      const prefix = cleanPossessiveOwnerName(parts[0]);
      if (isLikelyExplicitOwnerLabel(prefix)) return prefix;
    }

    const possessiveMatch = cleanedStem.match(/^([A-Za-z][A-Za-z .'\u2019-]{1,48}?)(?:['\u2019]s|s['\u2019])\s+(?:daily|monthly|weekly|bidder\s+support|support|team)?\s*tracker\b/i);
    if (possessiveMatch) {
      const cand = cleanPossessiveOwnerName(possessiveMatch[1]);
      if (isLikelyExplicitOwnerLabel(cand)) return cand;
    }

    const prefixTrackerMatch = cleanedStem.match(/^([A-Za-z][A-Za-z .'\u2019-]{1,48}?)\s+(?:bidder\s+support|daily|monthly|weekly)\s+tracker\b/i);
    if (prefixTrackerMatch) {
      const cand = cleanPossessiveOwnerName(prefixTrackerMatch[1]);
      if (isLikelyExplicitOwnerLabel(cand)) return cand;
    }

    const bareCand = cleanPossessiveOwnerName(cleanedStem);
    if (/^[A-Za-z]{2,20}(?:\s+[A-Za-z]\.?)?(?:\s+[A-Za-z'-]{2,24}){1,2}$/.test(bareCand) && isLikelyExplicitOwnerLabel(bareCand)) {
      return bareCand;
    }

    return '';
  }

  function inferExplicitAgentFromPathSegments(pathSegments = []) {
    const segs = Array.isArray(pathSegments) ? pathSegments : [];
    for (let i = segs.length - 1; i >= 0; i--) {
      const seg = cleanPossessiveOwnerName(segs[i]);
      if (!seg || /^[_.]/.test(seg) || GENERIC_DIR_RE.test(seg) || MONTH_YEAR_RE.test(seg)) continue;
      if (isLikelyExplicitOwnerLabel(seg)) return seg;
    }
    return '';
  }

  function inferAgentNameFromPath(fileName, pathSegments = [], configAgentName = '') {
    const cfgName = String(configAgentName || '').replace(/\s+/g, ' ').trim();
    // Priority 1: Authoritative TrackerConfig agentName always wins when valid
    if (isValidConfiguredAgentName(cfgName)) {
      return cfgName;
    }

    // Priority 2: Explicit parent agent folder name (e.g., Agents/Aaron/...)
    const folderOwner = inferExplicitAgentFromPathSegments(pathSegments);
    if (folderOwner) return folderOwner;

    // Priority 3 (Last Resort): Explicit owner extracted from workbook filename
    const fileOwner = inferExplicitAgentFromFileName(fileName);
    if (fileOwner) return fileOwner;

    if (cfgName) return cfgName;
    return 'Unnamed Agent';
  }

  function inferAgentFromPath(fileName, pathSegments = [], configAgentName = '') {
    const agentName = inferAgentNameFromPath(fileName, pathSegments, configAgentName);
    const agentSlug = normalizeAgentSlug(agentName);
    const workbookSlug = normalizeWorkbookSlug(fileName);
    const dedupKey = `${agentSlug}::${stripAgentPrefixFromSlug(workbookSlug, agentSlug)}`;
    return { agentName, agentSlug, workbookSlug, dedupKey };
  }

  function readTrackerConfig(workbook) {
    const result = {
      ledgerId: '',
      agentUuid: '',
      agentName: '',
      role: '',
      profileName: '',
      schemaMode: '',
      columns: []
    };
    if (!workbook || !Array.isArray(workbook.worksheets)) return result;

    const cfgSheet = workbook.worksheets.find((ws) => ws && /^_?tracker[\s_-]*config$/i.test(String(ws.name || '').trim()));
    if (!cfgSheet) return result;

    const assignKeyVal = (keyRaw, valRaw) => {
      const key = String(keyRaw || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
      const val = String(valRaw || '').trim();
      if (!key) return;
      if (key === 'ledgerid' && UUID_RE.test(val)) result.ledgerId = val.toLowerCase();
      else if ((key === 'agentuuid' || key === 'owneruuid' || key === 'useruuid') && UUID_RE.test(val)) result.agentUuid = val.toLowerCase();
      else if ((key === 'agentname' || key === 'ownername' || key === 'displayname') && val) result.agentName = val;
      else if ((key === 'role' || key === 'agentrole') && val) result.role = val;
      else if (key === 'profilename' && val) result.profileName = val;
      else if (key === 'schemamode' && val) result.schemaMode = val;
      else if (key === 'columns' && val) {
        try {
          const parsedCols = JSON.parse(val);
          if (Array.isArray(parsedCols)) result.columns = parsedCols;
        } catch (_) { /* ignore malformed columns JSON */ }
      }
    };

    const inspectJsonObject = (obj) => {
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
      Object.entries(obj).forEach(([k, v]) => {
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          const normKey = String(k || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
          if (normKey === 'agent' || normKey === 'agentidentity' || normKey === 'owner' || normKey === 'profile' || normKey === 'config') {
            inspectJsonObject(v);
            return;
          }
        }
        assignKeyVal(k, typeof v === 'object' && v !== null ? JSON.stringify(v) : v);
      });
    };

    const maxRows = Math.min(cfgSheet.rowCount || 50, 100);
    for (let r = 1; r <= maxRows; r++) {
      const row = cfgSheet.getRow(r);
      if (!row) continue;
      const c1 = extractCellText(row.getCell(1).value);
      const c2 = extractCellText(row.getCell(2).value);

      if (c1.startsWith('{') && c1.endsWith('}')) {
        try {
          inspectJsonObject(JSON.parse(c1));
        } catch (_) { /* ignore malformed JSON cell */ }
      } else if (c2.startsWith('{') && c2.endsWith('}') && !c1) {
        try {
          inspectJsonObject(JSON.parse(c2));
        } catch (_) { /* ignore malformed JSON cell */ }
      } else if (c1) {
        assignKeyVal(c1, c2);
      }
    }

    return result;
  }

  function detectHeaderRow(ws, configColumns = []) {
    const maxScanRows = Math.min(ws.rowCount || 10, 10);
    const maxCols = Math.max(ws.columnCount || 0, 15);
    let best = null;

    for (let r = 1; r <= maxScanRows; r++) {
      const row = ws.getRow(r);
      if (!row) continue;
      const colMap = {};
      const headerNames = {};
      let recognizedCount = 0;
      let nonEmptyCount = 0;

      for (let c = 1; c <= maxCols; c++) {
        const text = extractCellText(row.getCell(c).value);
        if (!text) continue;
        nonEmptyCount++;
        headerNames[c] = text;

        for (const [field, pattern] of Object.entries(HEADER_PATTERNS)) {
          if (colMap[field] === undefined && pattern.test(text)) {
            colMap[field] = c;
            recognizedCount++;
            break;
          }
        }
      }

      if (recognizedCount >= 2 || (colMap.subject !== undefined && nonEmptyCount >= 2)) {
        const score = recognizedCount * 10 + nonEmptyCount;
        if (!best || score > best.score) {
          best = { headerRowNumber: r, colMap, headerNames, maxCols, score };
        }
      }
    }

    if (!best) return null;

    // Merge tracking role column from TrackerConfig if specified
    if (Array.isArray(configColumns) && best.colMap.trackingUuid === undefined) {
      for (const colDef of configColumns) {
        if (!colDef) continue;
        const role = String(colDef.role || '').toLowerCase();
        const hdr = String(colDef.header || colDef.label || '').trim().toLowerCase();
        if (role === 'tracking' || role === 'trackinguuid' || role === 'uuid') {
          if (Number(colDef.col) > 0) {
            best.colMap.trackingUuid = Number(colDef.col);
            break;
          }
          if (hdr) {
            const matchedCol = Object.entries(best.headerNames).find(([, name]) => name.toLowerCase() === hdr);
            if (matchedCol) {
              best.colMap.trackingUuid = Number(matchedCol[0]);
              break;
            }
          }
        }
      }
    }

    // Fallback scan for hidden Column K (11) or any unmapped column carrying UUIDv4s
    if (best.colMap.trackingUuid === undefined) {
      const dataStart = best.headerRowNumber + 1;
      const dataEnd = Math.min(ws.rowCount || dataStart + 25, best.headerRowNumber + 30);
      const mappedCols = new Set(Object.values(best.colMap));
      const scanCols = Math.max(best.maxCols, 15);
      const candidateCounts = new Map();

      for (let r = dataStart; r <= dataEnd; r++) {
        const row = ws.getRow(r);
        if (!row) continue;
        for (let c = 1; c <= scanCols; c++) {
          if (mappedCols.has(c)) continue;
          const txt = extractCellText(row.getCell(c).value);
          if (UUID_RE.test(txt)) {
            candidateCounts.set(c, (candidateCounts.get(c) || 0) + 1);
          }
        }
      }

      if (candidateCounts.has(11)) {
        best.colMap.trackingUuid = 11;
      } else if (candidateCounts.size > 0) {
        const topCol = Array.from(candidateCounts.entries()).sort((a, b) => b[1] - a[1])[0][0];
        best.colMap.trackingUuid = topCol;
      }
    }

    return best;
  }

  function inferActionCategory(requestedAction) {
    const act = String(requestedAction || '').trim();
    if (!act) return 'Uncategorized';
    if (/title|bill\s*of\s*sale|lien|notary|salvage\s*cert|doc\s*correction|poa|power\s*of\s*attorney|odometer/i.test(act)) {
      return 'Titles & Ownership';
    }
    if (/fee|credit|wire|payment|epay|refund|invoice|relist|sales\s*tax/i.test(act)) {
      return 'Billing, Fees & Payments';
    }
    if (/key|pickup|delivery|gate\s*pass|yard|release|tow|transporter/i.test(act)) {
      return 'Yard & Release Ops';
    }
    if (/bid\s*limit|bid\s*history|eligib|can't\s*bid|cant\s*bid/i.test(act)) {
      return 'Bidding & Eligibility';
    }
    if (/activation|cardholder|onboarding|bidder\s*seat|remove\s*bidder|account\s*status/i.test(act)) {
      return 'Account & Access';
    }
    if (/complaint|damage|lot\s*question|condition\s*report|arbitration|dispute/i.test(act)) {
      return 'Lot & Dispute Review';
    }
    return 'General Support';
  }

  function extractTicketFromSubject(subject) {
    const s = String(subject || '');
    const ticketPattern = s.match(/\[([A-Za-z]{2,8}-\d{2,4}-\d{3,6})\]/);
    if (ticketPattern) return ticketPattern[1].toUpperCase();
    const bracketMatches = s.matchAll(/\[([A-Za-z0-9_-]{4,24})\]/g);
    for (const m of bracketMatches) {
      if (!/^(external|ext|urgent|fw|fwd|re)$/i.test(m[1])) {
        return m[1].toUpperCase();
      }
    }
    const bare = s.match(/\b([A-Z]{2,6}-\d{2,4}-\d{3,6}|20\d{2}-\d{2}-\d{3,6})\b/);
    if (bare) return bare[1].toUpperCase();
    return '';
  }

  function appendChronologicalNote(existingNotes, dateLabel, newNote) {
    const rawLines = String(newNote || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (rawLines.length === 0) return existingNotes || '';

    const collected = [];
    const stripAuthor = (nc) => String(nc || '').replace(/^\([^)]{1,60}\)\s+/, '').trim();
    const ingestLine = (line, fallbackDate) => {
      const parsed = parseUniformNoteLine(line);
      if (!parsed) return;
      const effectiveDate = parsed.normDate || (fallbackDate ? formatDateKeyMmDdYyyy(toDateKeyYyyyMmDd(fallbackDate)) || fallbackDate : '');
      const formatted = parsed.hasExplicitStamp
        ? `[${parsed.canonicalStamp}] ${parsed.coreText}`
        : (effectiveDate ? `[${effectiveDate}] ${parsed.coreText}` : parsed.coreText);
      const candBase = stripAuthor(parsed.normCore);
      const idx = collected.findIndex((item) => {
        if (item.normCore === parsed.normCore) {
          return !parsed.hasExplicitStamp || !item.normDate || item.normDate === effectiveDate;
        }
        return Boolean(candBase && stripAuthor(item.normCore) === candBase && item.normDate === effectiveDate);
      });
      if (idx !== -1) {
        if (parsed.hasTime && !collected[idx].hasTime) {
          collected[idx].hasTime = true;
          collected[idx].formatted = formatted;
        }
        return;
      }
      collected.push({ normDate: effectiveDate, hasTime: parsed.hasTime, normCore: parsed.normCore, formatted });
    };

    if (existingNotes) {
      String(existingNotes).split(/\r?\n/).forEach((l) => ingestLine(l, ''));
    }
    rawLines.forEach((l) => ingestLine(l, dateLabel));
    return collected.map((c) => c.formatted).join('\n');
  }

  function parseWorkbookObject(wb, meta = {}) {
    const fileName = String(meta.fileName || 'Workbook.xlsx');
    const pathSegments = Array.isArray(meta.pathSegments) ? meta.pathSegments : [];
    const cfg = readTrackerConfig(wb);

    const inferred = inferAgentFromPath(fileName, pathSegments, cfg.agentName);
    const hasCfgUuid = UUID_RE.test(String(cfg.agentUuid || '').trim());
    const hasCfgName = isValidConfiguredAgentName(cfg.agentName);
    const hasConfigAgent = Boolean(hasCfgUuid || hasCfgName);
    const workbookAgentName = inferred.agentName;
    const workbookAgentUuid = hasCfgUuid
      ? String(cfg.agentUuid).trim().toLowerCase()
      : deterministicAgentUuid(workbookAgentName);
    const workbookSlug = inferred.workbookSlug;

    const fallbackYearMatch = fileName.match(/\b(20\d{2})\b/);
    const fallbackYear = fallbackYearMatch ? parseInt(fallbackYearMatch[1], 10) : new Date().getFullYear();

    const dateSheets = [];
    const otherSheets = [];

    (wb.worksheets || []).forEach((ws, idx) => {
      if (!ws) return;
      if (ws.state === 'hidden' || ws.state === 'veryHidden') return;
      const sName = String(ws.name || '').trim();
      if (!sName || SKIP_SHEET_RE.test(sName)) return;

      const parsedDate = parseSheetDate(sName, fallbackYear);
      if (parsedDate) {
        dateSheets.push({ ws, sheetName: sName, dateStr: parsedDate.dateStr, sortKey: parsedDate.sortKey, idx });
      } else {
        otherSheets.push({ ws, sheetName: sName, dateStr: '', sortKey: idx, idx });
      }
    });

    dateSheets.sort((a, b) => (a.sortKey !== b.sortKey ? a.sortKey - b.sortKey : a.idx - b.idx));
    const orderedSheets = dateSheets.length > 0 ? dateSheets : otherSheets;

    const recordsMap = new Map();
    let sheetsScanned = 0;
    let latestSheetName = '';

    for (const sheetMeta of orderedSheets) {
      const { ws, sheetName, dateStr } = sheetMeta;
      const headerInfo = detectHeaderRow(ws, cfg.columns);
      if (!headerInfo) continue;

      sheetsScanned++;
      latestSheetName = sheetName;
      const { headerRowNumber, colMap, headerNames, maxCols } = headerInfo;
      const rowCount = ws.rowCount || 0;
      const seenSheetFallbackKeys = new Map();

      for (let r = headerRowNumber + 1; r <= rowCount; r++) {
        const row = ws.getRow(r);
        if (!row) continue;

        const getField = (field) => {
          const colIdx = colMap[field];
          return colIdx ? extractCellText(row.getCell(colIdx).value) : '';
        };

        const subject = getField('subject');
        let ticketNumber = getField('ticketNumber').toUpperCase();
        const brokerName = getField('brokerName');
        const masterNumber = getField('masterNumber').toUpperCase();
        const bidderNumber = getField('bidderNumber').toUpperCase();
        const requestedAction = getField('requestedAction');
        const actionCategory = getField('actionCategory');
        const yardNumber = getField('yardNumber').toUpperCase();
        const lotNumbers = getField('lotNumbers');
        const notes = getField('notes');
        const status = getField('status');
        const rawTrackingUuid = getField('trackingUuid');
        const parentTrackingUuid = getField('parentTrackingUuid');
        const cellAgentName = getField('agentName');
        const rowAgentName = isValidConfiguredAgentName(cellAgentName) ? cellAgentName : workbookAgentName;
        const firstSeenCell = getField('firstSeenDate');
        const lastSeenCell = getField('lastSeenDate');
        const overdueCell = getField('overdue');

        // Skip completely blank data rows
        if (!subject && !ticketNumber && !brokerName && !masterNumber && !requestedAction && !lotNumbers && !notes) {
          continue;
        }

        if (!ticketNumber && subject) {
          ticketNumber = extractTicketFromSubject(subject);
        }

        const effectiveDate = dateStr || lastSeenCell || firstSeenCell || sheetName;
        const rowAgentSlug = normalizeAgentSlug(rowAgentName);

        let trackingUuid = '';
        if (UUID_RE.test(rawTrackingUuid)) {
          trackingUuid = rawTrackingUuid.toLowerCase();
        } else {
          const baseIdentity = ticketNumber
            ? `ticket:${ticketNumber}`
            : `subj:${subject.toLowerCase()}|mast:${masterNumber}|lots:${lotNumbers.toLowerCase()}`;
          const baseKey = `${rowAgentSlug}::${workbookSlug}::${baseIdentity}`;
          const occ = (seenSheetFallbackKeys.get(baseKey) || 0) + 1;
          seenSheetFallbackKeys.set(baseKey, occ);
          const uniqueKey = occ > 1 ? `${baseKey}#${occ}` : baseKey;
          trackingUuid = stableHashId(uniqueKey);
        }

        // Capture any unmapped non-empty columns into customValues
        const mappedCols = new Set(Object.values(colMap));
        const customValues = {};
        for (let c = 1; c <= maxCols; c++) {
          if (mappedCols.has(c) || !headerNames[c]) continue;
          const v = extractCellText(row.getCell(c).value);
          if (v) customValues[headerNames[c]] = v;
        }

        const isOverdueFlag = /overdue/i.test(status) || /^(yes|true|1|overdue)$/i.test(overdueCell);
        const timelineEntry = {
          date: effectiveDate,
          sheetName,
          rowNumber: r,
          status: status || 'Pending',
          isOverdue: isOverdueFlag,
          notes
        };

        const existing = recordsMap.get(trackingUuid);
        if (!existing) {
          recordsMap.set(trackingUuid, {
            trackingUuid,
            parentTrackingUuid: UUID_RE.test(parentTrackingUuid) ? parentTrackingUuid.toLowerCase() : null,
            subject,
            ticketNumber,
            masterTicketNumber: '',
            subTicketNumbers: [],
            brokerName,
            masterNumber,
            bidderNumber,
            requestedAction,
            actionCategory: actionCategory || inferActionCategory(requestedAction),
            yardNumber,
            lotNumbers,
            notes: appendChronologicalNote('', effectiveDate, notes),
            status: status || 'Pending',
            customValues,
            firstSeenDate: firstSeenCell || effectiveDate,
            lastSeenDate: lastSeenCell || effectiveDate,
            latestSheetName: sheetName,
            latestRowNumber: r,
            carryCount: 1,
            isOverdue: isOverdueFlag,
            overdueReason: isOverdueFlag ? (overdueCell || 'Overdue') : '',
            lastAccessedAt: '',
            timeline: [timelineEntry],
            _rowAgentName: rowAgentName,
            _seenSheets: new Set([sheetName])
          });
        } else {
          if (subject) existing.subject = subject;
          if (ticketNumber) existing.ticketNumber = ticketNumber;
          if (brokerName) existing.brokerName = brokerName;
          if (masterNumber) existing.masterNumber = masterNumber;
          if (bidderNumber) existing.bidderNumber = bidderNumber;
          if (requestedAction) existing.requestedAction = requestedAction;
          if (actionCategory) existing.actionCategory = actionCategory;
          else if (requestedAction && (!existing.actionCategory || existing.actionCategory === 'Uncategorized')) {
            existing.actionCategory = inferActionCategory(requestedAction);
          }
          if (yardNumber) existing.yardNumber = yardNumber;
          if (lotNumbers) existing.lotNumbers = lotNumbers;
          if (status) existing.status = status;
          if (rowAgentName) existing._rowAgentName = rowAgentName;
          if (Object.keys(customValues).length > 0) {
            existing.customValues = { ...existing.customValues, ...customValues };
          }
          existing.notes = appendChronologicalNote(existing.notes, effectiveDate, notes);
          existing.lastSeenDate = lastSeenCell || effectiveDate;
          existing.latestSheetName = sheetName;
          existing.latestRowNumber = r;
          existing._seenSheets.add(sheetName);
          existing.carryCount = existing._seenSheets.size;
          existing.isOverdue = isOverdueFlag;
          if (isOverdueFlag && !existing.overdueReason) existing.overdueReason = overdueCell || 'Overdue';
          existing.timeline.push(timelineEntry);
        }
      }
    }

    const records = Array.from(recordsMap.values()).map((rec) => {
      const { _seenSheets, _rowAgentName, ...clean } = rec;
      if (_rowAgentName && _rowAgentName !== workbookAgentName) {
        clean.rowAgentName = _rowAgentName;
      }
      return clean;
    });

    return {
      schemaVersion: 'trackerui.mirror.v1',
      ledgerId: cfg.ledgerId || '',
      agent: {
        agentUuid: workbookAgentUuid,
        agentName: workbookAgentName,
        role: cfg.role || 'Agent',
        hasConfigAgent
      },
      workbook: {
        workbookSlug,
        fileName,
        profileName: cfg.profileName || 'Excel Workbook',
        schemaMode: cfg.schemaMode || 'xlsx',
        sheetCount: (wb.worksheets || []).length,
        latestSheetName
      },
      records,
      sheetsScanned
    };
  }

  async function parseWorkbookBuffer(arrayBuffer, meta = {}) {
    if (typeof ExcelJS === 'undefined') {
      throw new Error('ExcelJS is unavailable. Connect online once so the PWA cache can store ExcelJS.');
    }
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(arrayBuffer);
    return parseWorkbookObject(wb, meta);
  }

  window.LedgerXlsxParser = {
    UUID_RE,
    slugify,
    isViewOnlyFileName,
    normalizeWorkbookSlug,
    normalizeAgentSlug,
    stripAgentPrefixFromSlug,
    cleanPossessiveOwnerName,
    areSameAgentIdentity,
    extractCellText,
    stableHashId,
    parseSheetDate,
    deterministicAgentUuid,
    isValidConfiguredAgentName,
    isCompletedStatus,
    parseRecordDateMs,
    toDateKeyYyyyMmDd,
    formatDateKeyMmDdYyyy,
    formatUniformTimestamp,
    parseUniformNoteLine,
    normalizeNoteTimestampLine,
    inferExplicitAgentFromFileName,
    inferExplicitAgentFromPathSegments,
    inferAgentNameFromPath,
    inferAgentFromPath,
    inferActionCategory,
    extractTicketFromSubject,
    readTrackerConfig,
    detectHeaderRow,
    parseWorkbookObject,
    parseWorkbookBuffer
  };
})();
