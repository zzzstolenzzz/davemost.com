// Which kind of Navy document a PDF's text is, so a dropped file can take the right import path. Never guesses: null if unsure.
import { isLes } from './les-parse.js';
import { isSigPage, ordersSdn } from './sig-parse.js';
import { parseEval } from './eval-parse.js';
import { parseFuneral } from './funeral-parse.js';
import { parseOrders, isDd214 } from './orders-parse.js';

// -> 'sig' | 'les' | 'eval' | 'funeral' | 'dd214' | 'orders' | null. The order of the checks matters.
export function docKind(text) {
  if (isSigPage(text)) return 'sig';
  if (isLes(text)) return 'les';
  if (parseEval(text).is) return 'eval';
  if (parseFuneral(text).kind) return 'funeral';
  if (isDd214(text)) return 'dd214';
  const [c] = parseOrders(text);
  // 'low' dates are just the first two dates found anywhere, which any letter or receipt has
  const dated = c.start && c.end && c.confidence.start !== 'low' && c.confidence.end !== 'low';
  return ordersSdn(text) || c.order_no || dated ? 'orders' : null;
}
