// FAKE demo data: a made-up reservist ("Jordan Sample"). No real person, unit, order number or pay.
// The demo PDFs in demo/ line up with it: the August LES pays the 2026 AT/ADT orders below, the November LES pays the
// pending November drill weekend and funeral, and the orders PDF is a future ADT school you can import.
export function demoData() {
  const y = (from, to, drills, at, extra = {}) => ({ from_date: from, to_date: to, drills, corr_courses: 0, membership: 15, active_duty_pts: 0, at_adt_pts: at, total_pts: null, note: '', in_progress: 0, ...extra });
  const years = [
    y('2015-04-12', '2016-04-11', 20, 0, { active_duty_pts: 223, note: 'IADT year' }),
    y('2016-04-12', '2017-04-11', 48, 14),
    y('2017-04-12', '2018-04-11', 50, 12),
    y('2018-04-12', '2019-04-11', 24, 0, { note: 'Missed drills (deployment for civilian job)' }),
    y('2019-04-12', '2020-04-11', 48, 14),
    y('2020-04-12', '2021-04-11', 46, 12),
    y('2021-04-12', '2022-04-11', 52, 33),
    y('2022-04-12', '2023-04-11', 48, 14),
    y('2023-04-12', '2024-04-11', 56, 143),
    y('2024-04-12', '2025-04-11', 48, 19),
    y('2025-04-12', '2026-04-11', 50, 19),
    y('2026-04-12', '2027-04-11', 20, 17, { in_progress: 1, asosh_as_of: '2026-09-30', note: 'Statement partial' }),
  ].map((r, i) => ({ id: i + 1, ...r }));
  let oid = 0;
  const o = (type, start, end, command, order_no, extra = {}) => ({
    id: ++oid, type, start, end, days: null, command, order_no, authority: '', note: '', verified: '', early_retire_counts: 'unknown',
    paid_les_id: null, paid_through: null, docs: [], sig: null, ...extra,
  });
  const orders = [
    o('ELST', '2015-05-04', '2015-12-12', 'RTC GREAT LAKES / A SCHOOL', '', { note: 'Boot camp + A-School', early_retire_counts: 'no' }),
    o('AT', '2016-08-01', '2016-08-14', 'NAVCYBERDEF EXAMPLE', '6100001', { early_retire_counts: 'no' }),
    o('AT', '2017-06-05', '2017-06-16', 'NAVCYBERDEF EXAMPLE', '6100002', { early_retire_counts: 'no' }),
    o('AT', '2019-09-09', '2019-09-22', 'NIOC EXAMPLE', '6100003', { early_retire_counts: 'no' }),
    o('AT', '2020-07-13', '2020-07-24', 'NIOC EXAMPLE', '6100004', { early_retire_counts: 'no' }),
    o('ADT – operational support', '2021-10-04', '2021-10-22', 'FLTCYBERCOM EXAMPLE', '6100005', { early_retire_counts: 'yes' }),
    o('AT', '2022-02-07', '2022-02-20', 'NIOC EXAMPLE', '6100006', { early_retire_counts: 'no' }),
    o('AT', '2022-08-08', '2022-08-21', 'NIOC EXAMPLE', '6100007', { early_retire_counts: 'no' }),
    o('ADT – school', '2023-05-01', '2023-05-12', 'CIWT DET EXAMPLE', '6100008', { early_retire_counts: 'yes' }),
    o('AT', '2023-09-11', '2023-09-24', 'NIOC EXAMPLE', '6100009', { early_retire_counts: 'no' }),
    o('ADOS', '2023-10-02', '2024-01-26', 'FLTCYBERCOM EXAMPLE', '6100099', { early_retire_counts: 'yes' }),
    o('AT', '2024-06-03', '2024-06-16', 'NIOC EXAMPLE', '6100010', { early_retire_counts: 'no' }),
    o('ADT', '2025-01-06', '2025-01-10', 'NIOC EXAMPLE', '6100011', { early_retire_counts: 'yes' }),
    o('AT', '2025-07-14', '2025-07-27', 'NIOC EXAMPLE', '6100012', { early_retire_counts: 'no' }),
    o('AT', '2026-08-10', '2026-08-21', 'NIOC EXAMPLE', '6100013', { early_retire_counts: 'no' }),
    o('ADT', '2026-08-24', '2026-08-28', 'NIOC EXAMPLE', '6100014', { early_retire_counts: 'yes' }),
  ];
  let did = 0;
  const d = (date, kind, periods, status, note = '') => ({ id: ++did, date, kind, periods, paid_periods: status === 'paid' ? periods : 0, status, les_id: null, note });
  const duty = [
    d('2026-10-17', 'drill', 2, 'paid', 'paid on LES 10/31'), d('2026-10-18', 'drill', 2, 'paid', 'paid on LES 10/31'),
    d('2026-10-21', 'funeral', 1, 'pending', 'Funeral honors — Example National Cemetery'),
    d('2026-11-07', 'drill', 2, 'pending', 'scheduled'), d('2026-11-08', 'drill', 2, 'pending', 'scheduled'),
    d('2026-11-19', 'funeral', 1, 'pending', 'Funeral honors'),
    d('2026-12-01', 'training', 1, 'pending', 'Funeral honors training'),
  ];
  const schedule = ['2026-10-17', '2026-10-18', '2026-11-07', '2026-11-08', '2026-12-05', '2026-12-06', '2027-01-09', '2027-01-10',
    '2027-02-06', '2027-02-07', '2027-03-06', '2027-03-07', '2027-04-10', '2027-04-11', '2027-05-01', '2027-05-02',
    '2027-06-05', '2027-06-06', '2027-08-07', '2027-08-08', '2027-09-11', '2027-09-12'].map(date => ({ date, periods: 2 }));
  return {
    version: 1, demo: true,
    profile: { name: 'Jordan Sample (DEMO)', rate: 'E-6', birth_month: 4, birth_year: 1988, plan: 'BRS', high36: '', gi_used: 0, gi_transferred: 0, join_date: '2015-04-12', planned_adt_days_per_year: '', dependent_label: 'Demo Kid', dependent_grade: 9 },
    years, orders, duty, schedule, les: [], alerts: [], evals: [],
    adt_schools: [{ name: 'Cyber Defense Fundamentals', days: 12 }, { name: 'Joint Intel Planning', days: 10 }, { name: 'Leadership (LPO)', days: 5 }],
    uc_rate: null,
  };
}
