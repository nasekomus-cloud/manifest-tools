// Порты отправления, записанные в манифесте системы сокращённо (кодом UN/LOCODE
// вместо названия): код → порт и страна для манифеста Калининграда. Таблица
// пользователя «терминалы и порты.xlsx» (2026-12-10), значения как в ней
// (двойной пробел в названии EL DEKHEILA схлопнут). Новый код — дописать сюда.
export const PORT_BY_CODE = {
  CNNSA: { port: 'NANSHA', country: 'CHINA' },
  CNFOC: { port: 'FUZHOU', country: 'CHINA' },
  CNQIN: { port: 'QINGDAO', country: 'CHINA' },
  CNTAG: { port: 'TAICANG', country: 'CHINA' },
  CNRZH: { port: 'RIZHAO', country: 'CHINA' },
  EGEDK: { port: 'EL DEKHEILA (Alexandria Old Port)', country: 'EGYPT' },
  CNSHA: { port: 'SHANGHAI', country: 'CHINA' },
  TRIST: { port: 'ISTANBUL', country: 'TURKEY' },
};
