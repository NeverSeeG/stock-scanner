/**
 * 扫描候选股票池
 * 基于回测报告中表现优异的标的
 */
export const SCAN_STOCKS = [
  // 精选高收益标的（累计收益>100%）
  { code: 'sz000418', name: '小天鹅A' },
  { code: 'sz000049', name: '德赛西威' },
  { code: 'sz000678', name: '襄阳轴承' },
  { code: 'sz000333', name: '美的集团' },
  { code: 'sh600887', name: '伊利股份' },
  { code: 'sh600519', name: '贵州茅台' },
  { code: 'sz000858', name: '五粮液' },
  { code: 'sh600809', name: '山西汾酒' },
  { code: 'sz000568', name: '泸州老窖' },
  { code: 'sh601888', name: '中国中免' },
  { code: 'sh600585', name: '海螺水泥' },
  { code: 'sz300274', name: '阳光电源' },
  { code: 'sz300394', name: '天孚通信' },
  { code: 'sz002371', name: '北方华创' },
  { code: 'sz300015', name: '爱尔眼科' },
  { code: 'sz300760', name: '迈瑞医疗' },
  { code: 'sh601012', name: '隆基绿能' },
  { code: 'sz300750', name: '宁德时代' },
  { code: 'sz002594', name: '比亚迪' },
  { code: 'sh601899', name: '紫金矿业' },
  { code: 'sz002475', name: '立讯精密' },
  { code: 'sh601138', name: '工业富联' },
  { code: 'sh600690', name: '海尔智家' },
  { code: 'sz000651', name: '格力电器' },
  { code: 'sh600276', name: '恒瑞医药' },
  { code: 'sh600900', name: '长江电力' },
  { code: 'sh600438', name: '通威股份' },
  { code: 'sz002202', name: '金风科技' },
  { code: 'sz000776', name: '广发证券' },
  { code: 'sh601688', name: '华泰证券' },
  { code: 'sh600837', name: '海通证券' },
  { code: 'sh600030', name: '中信证券' },
  { code: 'sh601318', name: '中国平安' },
  { code: 'sh600036', name: '招商银行' },
  { code: 'sz000001', name: '平安银行' },
  { code: 'sh601166', name: '兴业银行' },
  { code: 'sz300059', name: '东方财富' },
  { code: 'sz300033', name: '同花顺' },
  { code: 'sh603288', name: '海天味业' },
  { code: 'sz002032', name: '苏泊尔' },
  { code: 'sz000002', name: '万科A' },
  { code: 'sh000001', name: '上证指数' }, // 大盘参考
  { code: 'sz399001', name: '深证成指' }, // 大盘参考
  // 关注个股（来自用户 MEMORY 关注标的）
  { code: 'sz002741', name: '双良节能' },
  { code: 'sz002759', name: '天际股份' },
  { code: 'sh600699', name: '均胜电子' },
]
