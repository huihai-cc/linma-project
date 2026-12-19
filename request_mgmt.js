/* ============================================================
   更新・需求管理 request_mgmt.js ｜ NO002-FIX1 v3
   ------------------------------------------------------------
   【相对 v2 的集中修复（ChatGPT Gate: PASS_WITH_FIX_REQUIRED）】
   【P0-01】登录：INDEPENDENT=邮箱验证码登录（发送/输入 6 位码，无口令通道）；
             SHARED_SECRET=不签发凭据，仅复用门户会话（面板提示登录门户后刷新）；
             会话身份一律以服务端 rmSession 验证结果为准；GAS 失败禁止回落 DEMO。
   【P0-02】GAS 写操作返回 op_id；失败提示含操作编号（可查询/恢复）。
   【P0-03】公开摘要与原始内容分离：他人视图仅 public_summary/public_status，
             不返回 title/problem/improve/评论/附件；统计改由服务端全量返回。
   【P0-04】全字段校验（空白拒绝、公式注入防护、幂等键校验）；成功提示仅在服务端确认后。
   【P0-05】业务拒绝与网络失败分层处理；网络失败不换幂等键重试。
   【P0-06】DEMO 镜像服务端道具：课室一致性、公开状态、幂等（op_kind）、reopen 清空日期。
   【P1】工具清单=门户现行注册表 20 项（旧名走别名映射）；评论/附件/管理/公告幂等；
         结构��内容哈希；申请课室锁定本人课室（管理员例外）。
   ============================================================ */
(function(global){
'use strict';

var RM = {};

/* ==================== 配置与常量 ==================== */

/* 真实 GAS URL 由页面 RM_PAGE_CONFIG 注入（部署时设置；留空 = DEMO 模式） */
function gasUrl(){ return (global.RM_PAGE_CONFIG && global.RM_PAGE_CONFIG.gasUrl) || ''; }

/* DEMO 模拟服务端配置（镜像 GAS Script Properties 语义；真实模式不使用） */
var RM_DEMO_CONFIG = {
  defaultAssigneeEmail: 'lin.ma@hakuhodody-one.co.jp',
  defaultAssigneeName: '马林',
  adminEmails: ['lin.ma@hakuhodody-one.co.jp']   /* P0-06：独立审批白名单 */
};

var STATUS = {
  PENDING:'待受理', NEED_INFO:'需要补充', ACCEPTED:'等待开发',
  DEVELOPING:'开发处理中', VERIFYING:'现场验证', RELEASED:'正式上线',
  DONE:'完了', ONHOLD:'暂缓', REJECTED:'不受理'
};
var OPEN_STATUSES = ['PENDING','NEED_INFO','ACCEPTED','DEVELOPING','VERIFYING','RELEASED','ONHOLD']; /* P1-01 未完了合计 */
/* NO003-D（P1-06）：需求一览默认只显示「尚需推进」的需求。
   DONE / REJECTED / RELEASED 默认隐藏：
     · DONE・REJECTED → 历史需求页签；
     · RELEASED（已上线待归档）→ 统计卡「上线待归档」入口（管理员点「完了」收口）。
   ⚠ 服务端 RM_OPEN_STATUSES **仍保留 RELEASED**（附件清理保护口径不变），
     此处只改「列表显示口径」，不影响业务结束判定。
   我的申请页签不受此限制（默认显示本人全部历史）。 */
var LIST_HIDDEN_STATUSES = ['DONE','REJECTED','RELEASED'];
/* 历史需求页签：只收「已完了 / 不受理」两态（RELEASED 属未归档，不进历史） */
var HISTORY_STATUSES = ['DONE','REJECTED'];
var REQ_TYPES = ['BUG修复','现有功能改善','新工具开发','业务规则追加','操作咨询','其他'];
var DEPTS = ['1課','2課','3課','4課','5課','6課','共通','其他'];
/* P1：工具清单与门户最新注册表 20 项核对（name_ja 精确写法） */
var TOOLS = ['ポータル共通','テキスト比較ツール','Excelクリーニング','Excelファイル軽量化','Excel比較',
  '画像比較ツール','Amazon DSP 設定チェック','DV360 設定チェック','読売専用 アップロード','読売ルール管理',
  '原稿配列ジェネレーター','地域表記変換チェック','トーチライトレポートMeta用','ターゲット推薦ツール','TVer',
  '3課チェック用ツール','3課 残タスク生成ツール','TVPR キーワード生成','三得利 UTM 檢查','その他'];
/* NO003-C v4：工具按课室分组（本地兜底；正常以 rmConfigCheck 下发的 tools_by_dept 为准） */
var NEW_TOOL_TYPE = '新工具开发';
var TOOL_DEPT = {
  '共通': ['ポータル共通','テキスト比較ツール','Excelクリーニング','Excelファイル軽量化','Excel比較','画像比較ツール','その他'],
  '1課': ['Amazon DSP 設定チェック','DV360 設定チェック','読売専用 アップロード','読売ルール管理',
          '原稿配列ジェネレーター','地域表記変換チェック','トーチライトレポートMeta用'],
  '2課': ['ターゲット推薦ツール','TVer'],
  '3課': ['3課チェック用ツール','3課 残タスク生成ツール'],
  '4課': [], '5課': [],
  '6課': ['TVPR キーワード生成','三得利 UTM 檢查'],
  '其他': []
};
var URGENCIES = ['通常','早め','なるはや','相談'];
function toolsFor(dept, type){
  if(String(type||'') === NEW_TOOL_TYPE) return ['その他'];
  var map = (state.cfg && state.cfg.tools_by_dept) || TOOL_DEPT;
  var list = map[String(dept||'')];
  return (list || []).slice();
}
/* 历史数据旧名 → 现行注册表名（导入/迁移展示用别名映射） */
var TOOL_ALIAS = {
  'TL Meta Report Studio':'トーチライトレポートMeta用', 'BPO週報':'ポータル共通',
  'TVer 設定チェック':'TVer', '3課チェックツール':'3課チェック用ツール',
  'TVPRキーワード生成':'TVPR キーワード生成', '三得利UTM檢查':'三得利 UTM 檢查',
  'Excel清洗':'Excelクリーニング', 'Excel数式清理':'Excelファイル軽量化',
  'DV360 設定チェック':'DV360 設定チェック'
};
function canonicalTool(name){
  var t = String(name==null?'':name);
  if(TOOLS.indexOf(t) >= 0) return t;
  return TOOL_ALIAS[t] || '';
}
/* P0-03：公开状态（粗粒度）与业务状态分离（与 GAS RM_PUBLIC_STATUS 一致） */
var PUBLIC_STATUS = ['受付','対応中','公開済','完了','非採用'];
var PUBLIC_STATUS_MAP = { PENDING:'受付', NEED_INFO:'対応中', ACCEPTED:'対応中', DEVELOPING:'対応中',
  VERIFYING:'対応中', ONHOLD:'対応中', RELEASED:'公開済', DONE:'完了', REJECTED:'非採用' };
function publicStatusOf(r){
  if(!r) return '対応中';
  if(r.public_status) return r.public_status;            /* 管理员显式设置优先 */
  return PUBLIC_STATUS_MAP[r.status] || '対応中';
}
function publicStatusClass(ps){
  return {'受付':'st-PENDING','対応中':'st-DEVELOPING','公開済':'st-RELEASED','完了':'st-DONE','非採用':'st-REJECTED'}[ps] || 'st-DEVELOPING';
}

var PRIORITIES = { high:'高', normal:'中', low:'低' };
var UPDATE_TYPES = { new:'新機能', improve:'改善', fix:'修正', add:'機能追加' };
/* 状态机（与 GAS RM_ALLOWED_TRANSITIONS 一致） */
var ALLOWED_TRANSITIONS = {
  PENDING:['ACCEPTED','NEED_INFO','REJECTED'], NEED_INFO:['PENDING','ACCEPTED','REJECTED','ONHOLD'],
  ACCEPTED:['DEVELOPING','ONHOLD','REJECTED'], DEVELOPING:['VERIFYING','ONHOLD','REJECTED'],
  VERIFYING:['RELEASED','DEVELOPING','DONE'], RELEASED:['DONE','DEVELOPING'], DONE:['PENDING'],
  ONHOLD:['ACCEPTED','DEVELOPING','REJECTED'], REJECTED:['PENDING']
};

/* ==================== 安全工具（P0-04/P0-05 前端镜像） ==================== */

function escapeHtml(s){
  return String(s==null?'':s).replace(/[&<>"']/g, function(c){
    return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];
  });
}
function fail(code, msg){ var e = new Error(msg||code); e.rmCode = code; e.code = code; e.msg = msg || code; return e; }
function assertText(value, field, maxLen){
  var t = String(value==null?'':value);
  if(t.length > maxLen) throw fail('FIELD_TOO_LONG', '字段超长: '+field);
  if(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(t)) throw fail('FIELD_INVALID', '字段含控制字符: '+field);
  var trimmed = t.trim();
  if(/^[=+@]/.test(trimmed)) throw fail('FORMULA_INJECT', '字段不得以 = + @ 开头（公式注入防护）');
  if(/^-\d+(\.\d+)?$/.test(trimmed)) throw fail('FORMULA_INJECT', '负数字值可能被表格当作公式/数值');
  return t;
}
function assertEnum(value, allowed, field){
  if(allowed.indexOf(String(value)) < 0) throw fail('FIELD_INVALID', '字段非法: '+field);
  return String(value);
}
function assertDate(value, field){
  var t = String(value==null?'':value).trim();
  if(!t) return '';
  if(!/^\d{4}-\d{2}-\d{2}$/.test(t)) throw fail('FIELD_INVALID', '日期格式应为 YYYY-MM-DD: '+field);
  var d = new Date(t + 'T00:00:00Z');
  if(isNaN(d.getTime()) || d.toISOString().slice(0,10) !== t) throw fail('FIELD_INVALID', '无效日期: '+field);
  return t;
}
function assertIdemKey(key){
  var t = String(key==null?'':key);
  if(!t || t.length < 8 || t.length > 64 || !/^[A-Za-z0-9_-]+$/.test(t)) throw fail('FIELD_INVALID', '幂等键非法');
  return t;
}
/* FIX3-05 契约同步：完整整数校验（拒绝 parseInt 前缀截取：'30junk'/'30.5' 等；与 GAS strictInt_ 同规则） */
function strictInt(raw){
  var t = String(raw==null?'':raw).trim();
  if(!/^-?\d+$/.test(t)) return NaN;
  return parseInt(t, 10);
}
/* 严格 Box URL（浏览器实现，与 GAS validateBoxUrl_ 同规则） */
function validateBoxUrl(raw){
  var url = String(raw==null?'':raw).trim();
  if(!url) return {ok:false, reason:'链接为空'};
  if(/[\u0000-\u001F\u007F\\]/.test(url)) return {ok:false, reason:'含控制字符或反斜杠'};
  if(url.indexOf('https://') !== 0) return {ok:false, reason:'仅允许 https 协议'};
  var u;
  try{ u = new URL(url); }catch(e){ return {ok:false, reason:'无法解析为 URL'}; }
  if(u.username || u.password || u.href.indexOf('@') >= 0) return {ok:false, reason:'URL 中不得包含凭证信息'};
  if(u.port && u.port !== '443') return {ok:false, reason:'非授权端口: '+u.port};
  if(!/^(?:[a-z0-9-]+\.)*box\.com$/i.test(u.hostname)) return {ok:false, reason:'仅允许 box.com 官方域名（含子域）'};
  return {ok:true, url:u.href};
}
/* Asia/Tokyo 月份（P1-01） */
function jstMonthOf(iso){
  if(!iso) return '';
  var d = new Date(iso);
  if(isNaN(d.getTime())) return '';
  var t = new Date(d.getTime() + 9*3600000);
  return t.getFullYear() + '-' + String(t.getMonth()+1).padStart(2,'0');
}
function jstCurrentMonth(){
  var t = new Date(Date.now() + 9*3600000);
  return t.getFullYear() + '-' + String(t.getMonth()+1).padStart(2,'0');
}
/* P1：结构化内容哈希（字段边界无歧义；DEMO 内一致性用途） */
function contentHash(obj){
  var keys = Object.keys(obj||{}).sort();
  var canon = {};
  keys.forEach(function(k){ canon[k] = obj[k]; });
  var str = JSON.stringify(canon);
  var h1 = 5381, h2 = 52711;
  for(var i=0;i<str.length;i++){ var c = str.charCodeAt(i); h1 = (h1*33 + c) >>> 0; h2 = (h2*31 + c) >>> 0; }
  return 'h' + h1.toString(16) + h2.toString(16) + '-' + str.length;
}

/* ==================== DEMO 服务层 v3（localStorage 模拟 GAS；NO001 回归测试兼容入口 RM.server） ==================== */

var DEMO_KEY = 'rm_demo_db_v3';
function demoDb(){ try{ var raw = localStorage.getItem(DEMO_KEY); if(raw) return JSON.parse(raw); }catch(e){} return null; }
function saveDb(db){ localStorage.setItem(DEMO_KEY, JSON.stringify(db)); }
function uid(){ return Date.now().toString(36) + Math.random().toString(36).slice(2,8); }
function nowIso(){ return new Date().toISOString(); }
function fmtDate(d){ var t=new Date(d); return t.getFullYear()+'/'+String(t.getMonth()+1).padStart(2,'0')+'/'+String(t.getDate()).padStart(2,'0'); }
function fmtDateTime(d){ var t=new Date(d); return fmtDate(t)+' '+String(t.getHours()).padStart(2,'0')+':'+String(t.getMinutes()).padStart(2,'0'); }
/* NO003-C：日期只显示年月日（不带时刻与时区）。非日期文本（如「なるはや」「1ヶ月以内」）原样返回。 */
function fmtYmd(v){
  if(v===undefined || v===null || v==='') return '';
  var s=String(v).trim();
  if(/^\d{4}-\d{1,2}-\d{1,2}$/.test(s)){ var p0=s.split('-'); return p0[0]+'-'+('0'+p0[1]).slice(-2)+'-'+('0'+p0[2]).slice(-2); }
  if(/^\d{4}\/\d{1,2}\/\d{1,2}$/.test(s)){ var p1=s.split('/'); return p1[0]+'-'+('0'+p1[1]).slice(-2)+'-'+('0'+p1[2]).slice(-2); }
  var t=new Date(s);
  if(isNaN(t.getTime())) return s;                        /* 非日期文本 → 原样 */
  return t.getFullYear()+'-'+String(t.getMonth()+1).padStart(2,'0')+'-'+String(t.getDate()).padStart(2,'0');
}

function seedDb(){
  var today = new Date();
  function daysAgo(n){ return new Date(today.getTime() - n*86400000).toISOString(); }
  var db = {
    users:[
      {email:'lin.ma@hakuhodody-one.co.jp', name:'马林', dept:'共通', position:'管理者'},
      {email:'zhang.wei@hakuhodody-one.co.jp', name:'张微', dept:'1課', position:'一般'},
      {email:'niu.cuizhu@hakuhodody-one.co.jp', name:'牛翠竹', dept:'1課', position:'一般'},
      {email:'liu.liwei@hakuhodody-one.co.jp', name:'劉 麗偉', dept:'2課', position:'一般'},
      {email:'zhang.mengtian@hakuhodody-one.co.jp', name:'张梦田', dept:'1課', position:'一般'},
      {email:'miao.qing@hakuhodody-one.co.jp', name:'苗青', dept:'共通', position:'一般'},
      /* P0-06 演示：门户「管理者」职务但不在本模块审批白名单 → 无审批权 */
      {email:'kudo.manager@hakuhodody-one.co.jp', name:'久保田（门户管理者）', dept:'共通', position:'管理者'}
    ],
    session:null, processed:[], requests:[], history:[], comments:[], attachments:[], notes:[],
    settings:{ retention_done_days:30, retention_rejected_days:7 }
  };
  var mk = function(email, dept, tool, type, title, problem, improve, status, days, pri, completedDaysAgo, rejectedDaysAgo, pubSummary){
    var u = db.users.filter(function(x){return x.email===email;})[0];
    var id = 'REQ-'+days.slice(0,10).replace(/-/g,'')+'-'+String(100+db.requests.length+1).slice(1);
    var r = { id:id, created_at:days, applicant_email:u.email, applicant_name:u.name, dept:u.dept,
      tool:tool, type:type, title:title, problem:problem, improve:improve, due_date:'', status:status,
      priority:pri||'normal', assignee_email:RM_DEMO_CONFIG.defaultAssigneeEmail,
      assignee_name:RM_DEMO_CONFIG.defaultAssigneeName, expected_date:'',
      dev_result:'', verify_result:'', release_version:'', reject_reason:'',
      completed_at:(completedDaysAgo!=null)?daysAgo(completedDaysAgo):'', rejected_at:(rejectedDaysAgo!=null)?daysAgo(rejectedDaysAgo):'',
      updated_at:days, reopened_count:0, special_hold:false,
      public_summary: pubSummary||'', public_status:'' };
    db.requests.push(r);
    db.history.push({request_id:id, ts:days, operator_email:u.email, operator_name:u.name,
      from_status:'', to_status:'PENDING', action:'create', reason:'提交申请'});
    return r;
  };
  mk('zhang.wei@hakuhodody-one.co.jp','1課','Amazon DSP 設定チェック','BUG修复',
    'FQ 全角表記誤判定','全角数字で書かれた FQ が「要確認」になる','半角に正規化して照合','DONE', daysAgo(45),'normal',45,null,
    'チェックツールの全角数字判定を改善し、照合精度を向上しました。');
  mk('liu.liwei@hakuhodody-one.co.jp','2課','TVer','BUG修复',
    'Ad Group の照合が外れる','ターゲティング番号の全角半角差異','番号正規化','DONE', daysAgo(40),'normal',40,null,
    '照合対象番号の正規化を実施しました。');
  mk('niu.cuizhu@hakuhodody-one.co.jp','1課','DV360 設定チェック','现有功能改善',
    'SDF 部分ダウンロード対応','SDFにCP・IOがない','取得済みデータで照合','DONE', daysAgo(33),'normal',33,null,
    'SDF 部分ダウンロードに対応しました。');
  mk('zhang.mengtian@hakuhodody-one.co.jp','1課','DV360 設定チェック','BUG修复',
    '広告シーケンス判定','比較不能で偽陽性','対象外表示に変更','DONE', daysAgo(31),'normal',31,null,'');
  mk('miao.qing@hakuhodody-one.co.jp','共通','Excel比較','现有功能改善',
    '数式比較の高速化','数式比較が遅い','キャッシュ導入','RELEASED', daysAgo(12),'normal',null,null,
    'Excel 比較ツールの数式比較を高速化しました。');
  mk('zhang.wei@hakuhodody-one.co.jp','1課','Amazon DSP 設定チェック','业务规则追加',
    '新 FMT の Product 項目対応','ASIN 比較ができない','Product 列比較追加','VERIFYING', daysAgo(9),'high',null,null,'');
  mk('liu.liwei@hakuhodody-one.co.jp','2課','TVer','现有功能改善',
    '空列のハイライト改善','差異位置が分かりにくい','スクロール位置固定','DEVELOPING', daysAgo(6),'normal',null,null,'');
  mk('miao.qing@hakuhodody-one.co.jp','共通','Excelクリーニング','BUG修复',
    'NBSP 清洗漏れ','inline string が残る','対象拡大','ACCEPTED', daysAgo(4),'normal',null,null,
    'Excel クリーニングの対象範囲拡大を準備中です。');
  mk('niu.cuizhu@hakuhodody-one.co.jp','1課','DV360 設定チェック','操作咨询',
    'OTT 予算比較の考え方','98%予算の扱いが不明','説明を追加','NEED_INFO', daysAgo(3),'normal',null,null,'');
  mk('zhang.mengtian@hakuhodody-one.co.jp','1課','Amazon DSP 設定チェック','现有功能改善',
    'オーディエンス名の大小文字','90days/90Days 誤報','大小文字同一視','ONHOLD', daysAgo(20),'low',null,null,'');
  mk('miao.qing@hakuhodody-one.co.jp','共通','Excelクリーニング','BUG修复',
    '合并单元格读取异常','縦結合セルで値が欠ける','マージ領域復元','REJECTED', daysAgo(8),'normal',null,8,'');
  mk('zhang.wei@hakuhodody-one.co.jp','1課','Excelファイル軽量化','新工具开发',
    '数式一括削除ツール','手作業で削除している','専用ツール化','PENDING', daysAgo(1),'normal',null,null,'');

  /* 附件（BOX_LINK_MODE 示例） */
  db.attachments.push(
    {id:uid(), request_id:db.requests[7].id, storage_mode:'BOX_LINK', url:'https://app.box.com/s/demo-attachments-1',
     original_name:'SDF_sample.csv', size:'2.4 MB', note:'下载样本', registered_by:'zhang.wei@hakuhodody-one.co.jp',
     registered_at:daysAgo(4), retention_until:'', status:'registered', deleted_at:'', deleted_by:'', delete_method:''},
    /* 完了 45 天（completed_at 驱动；updated_at 虽为近值仍按 completed_at 判定） */
    {id:uid(), request_id:db.requests[0].id, storage_mode:'BOX_LINK', url:'https://app.box.com/s/demo-attachments-2',
     original_name:'FQ_sample.xlsx', size:'1.1 MB', note:'', registered_by:'zhang.wei@hakuhodody-one.co.jp',
     registered_at:daysAgo(44), retention_until:'', status:'registered', deleted_at:'', deleted_by:'', delete_method:''},
    /* 不受理 8 天（rejected_at 驱动） */
    {id:uid(), request_id:db.requests[10].id, storage_mode:'BOX_LINK', url:'https://app.box.com/s/demo-attachments-3',
     original_name:'merge_cells.xlsx', size:'0.3 MB', note:'', registered_by:'miao.qing@hakuhodody-one.co.jp',
     registered_at:daysAgo(8), retention_until:'', status:'registered', deleted_at:'', deleted_by:'', delete_method:''},
    /* 处理中需求附件（不进清理清单） */
    {id:uid(), request_id:db.requests[8].id, storage_mode:'BOX_LINK', url:'https://app.box.com/s/demo-attachments-5',
     original_name:'ott_budget.xlsx', size:'0.5 MB', note:'', registered_by:'niu.cuizhu@hakuhodody-one.co.jp',
     registered_at:daysAgo(3), retention_until:'', status:'registered', deleted_at:'', deleted_by:'', delete_method:''}
  );
  /* 本月完了演示需求（completed_at 本月 → 本月完了=1；附件不进清理清单） */
  (function(){
    var u = db.users[1];
    var id = 'REQ-'+daysAgo(5).slice(0,10).replace(/-/g,'')+'-901';
    var r = { id:id, created_at:daysAgo(6), applicant_email:u.email, applicant_name:u.name, dept:u.dept,
      tool:'Excel比較', type:'现有功能改善', title:'列幅比較の改善（本月完了演示）', problem:'列幅差異が見えにくい',
      improve:'列幅を比較対象に', due_date:'', status:'DONE', priority:'normal',
      assignee_email:RM_DEMO_CONFIG.defaultAssigneeEmail, assignee_name:RM_DEMO_CONFIG.defaultAssigneeName,
      expected_date:'', dev_result:'列幅比較実装', verify_result:'現場検収済', release_version:'v2.1', reject_reason:'',
      completed_at:daysAgo(5), rejected_at:'', updated_at:daysAgo(5), reopened_count:0, special_hold:false,
      public_summary:'列幅の比較に対応した改善版を公開しました。', public_status:'' };
    db.requests.push(r);
    db.history.push({request_id:id, ts:daysAgo(6), operator_email:u.email, operator_name:u.name,
      from_status:'', to_status:'PENDING', action:'create', reason:'提交申请'});
    db.history.push({request_id:id, ts:daysAgo(5), operator_email:RM_DEMO_CONFIG.defaultAssigneeEmail,
      operator_name:RM_DEMO_CONFIG.defaultAssigneeName, from_status:'PENDING', to_status:'DONE',
      action:'transition', reason:'完了（本月完了统计演示）'});
  })();

  db.comments.push(
    {id:uid(), request_id:db.requests[8].id, ts:daysAgo(2), author_email:'lin.ma@hakuhodody-one.co.jp',
     author_name:'马林', role:'admin', body:'需要补充实际案件的截图与设定表样本，以便判断 98% 预算的读取路径。'},
    {id:uid(), request_id:db.requests[8].id, ts:daysAgo(1.5), author_email:'niu.cuizhu@hakuhodody-one.co.jp',
     author_name:'牛翠竹', role:'user', body:'资料已通过公司 Box 上传，稍后在本需求附件区登记链接。'}
  );

  db.notes.push(
    {id:uid(), published_at:daysAgo(12), tool:'Excel比較', update_type:'improve', version:'v26.1',
     summary:'数式比較にキャッシュを導入し、複数回の比較を高速化。', request_id:db.requests[4].id,
     publisher:'马林', publisher_email:'lin.ma@hakuhodody-one.co.jp', tool_href:'excel_compare.html', migrated:false},
    {id:uid(), published_at:daysAgo(40), tool:'TVer', update_type:'fix', version:'FIX4-B',
     summary:'Benesse Survey SP 実案件の本番検収を通過（一致123／不一致0／要確認4）。', request_id:db.requests[1].id,
     publisher:'马林', publisher_email:'lin.ma@hakuhodody-one.co.jp', tool_href:'tver_check.html', migrated:false}
  );
  /* P1-04：历史公告种子（门户 UPDATE_LOG 迁移演示） */
  if(global.RM_SEED_NOTES && global.RM_SEED_NOTES.length){
    global.RM_SEED_NOTES.slice(0, 10).forEach(function(s){
      db.notes.push({ id:s.note_id, published_at:s.published_at, tool:canonicalTool(s.tool)||s.tool, update_type:s.update_type,
        version:'', summary:s.summary, request_id:'', publisher:s.publisher_name||'（迁移）',
        publisher_email:'', tool_href:'', migrated:true });
    });
  }
  return db;
}

var server = (function(){
  function db(){ var d = demoDb(); if(!d){ d = seedDb(); saveDb(d);} return d; }
  function isAdminEmail(email){ return RM_DEMO_CONFIG.adminEmails.indexOf(String(email||'').toLowerCase()) >= 0; }
  function session(){
    var d = db();
    if(d.session && d.session.email){
      var u = d.users.filter(function(x){return x.email===d.session.email;})[0];
      if(u) return {email:u.email, name:u.name, dept:u.dept, position:u.position, is_admin:isAdminEmail(u.email)};
    }
    return null;
  }
  function requireSession(){ if(!session()) throw fail('UNAUTHORIZED','未登录（模拟会话不存在）'); }
  function requireRmAdmin(){ /* P0-06：白名单（职务无关） */
    var s = session(); if(!s) throw fail('UNAUTHORIZED','未登录');
    if(!isAdminEmail(s.email)) throw fail('FORBIDDEN','不在本模块审批白名单');
    return s;
  }
  function logHistory(d, req, action, from, to, reason){
    var s = session();
    d.history.push({request_id:req.id, ts:nowIso(), operator_email:s.email, operator_name:s.name,
      from_status:from||'', to_status:to||'', action:action, reason:reason||''});
    req.updated_at = nowIso();
  }
  function nextReqId(d){
    var day = fmtDate(Date.now()).replace(/\//g,'');
    var prefix = 'REQ-'+day+'-';
    var max = 0;
    d.requests.forEach(function(r){ if(r.id.indexOf(prefix)===0){ var n=parseInt(r.id.slice(prefix.length),10); if(!isNaN(n)&&n>max) max=n; } });
    return prefix + String(max+1).padStart(3,'0');
  }
  /* P1：幂等（op_kind 区分动作 + 结构化哈希） */
  function idemLookup(d, key, kind, user, hash){
    if(!key) return null;
    var ex = d.processed.filter(function(p){ return p.key===key && p.op_kind===kind; })[0];
    if(ex){
      if(ex.user_email !== user.email) throw fail('IDEMPOTENCY_CONFLICT','跨用户幂等冲突');
      if(ex.content_hash !== hash) throw fail('IDEMPOTENCY_CONFLICT','幂等键内容不一致');
      return ex;
    }
    return null;
  }
  function idemRecord(d, key, kind, user, hash, outId){
    if(!key) return;
    d.processed.push({key:key, op_kind:kind, request_id:outId, received_at:nowIso(), user_email:user.email, content_hash:hash,
      op_id:'OP-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,8)});
    if(d.processed.length>500) d.processed.shift();
  }
  /* P0-03：他人视图公开 DTO（不含原始标题/问题/改善/申请人） */
  function publicRowDto(r){
    return { id:r.id, created_at:r.created_at, dept:r.dept, tool:r.tool, type:r.type,
      public_summary:r.public_summary||'', public_status:publicStatusOf(r), updated_at:r.updated_at };
  }
  function rowDto(r){
    return { id:r.id, created_at:r.created_at, dept:r.dept, tool:r.tool, type:r.type,
      title:r.title, status:r.status, priority:r.priority, applicant_name:r.applicant_name,
      applicant_email:r.applicant_email, assignee_name:r.assignee_name,
      completed_at:r.completed_at, rejected_at:r.rejected_at, updated_at:r.updated_at,
      public_summary:r.public_summary||'', public_status:publicStatusOf(r) };
  }
  function computeStatsAll(d){
    var month = jstCurrentMonth();
    var c = { open:0, PENDING:0, ACCEPTED:0, DEVELOPING:0, VERIFYING:0, doneMonth:0 };
    d.requests.forEach(function(r){
      if(OPEN_STATUSES.indexOf(r.status)>=0) c.open++;
      if(c[r.status]!=null) c[r.status]++;
      if(r.status==='DONE' && jstMonthOf(r.completed_at)===month) c.doneMonth++;
    });
    return c;
  }

  var api = {
    session: session,

    loginDemo:function(email){
      var d = db();
      var u = d.users.filter(function(x){return x.email===email;})[0];
      if(!u) throw fail('NOT_FOUND','模拟用户不存在');
      d.session = {email:u.email};
      saveDb(d); return session();
    },
    logoutDemo:function(){ var d = db(); d.session=null; saveDb(d); },

    listRequests:function(){
      var s = session();
      var d = db();
      var rows = d.requests.map(function(r){
        var mine = s && (isAdminEmail(s.email) || s.email===r.applicant_email);
        if(!mine) return publicRowDto(r);
        return { id:r.id, created_at:r.created_at, dept:r.dept, tool:r.tool, type:r.type,
          title:r.title, status:r.status, priority:r.priority, applicant_name:r.applicant_name,
          applicant_email:r.applicant_email, assignee_name:r.assignee_name,
          completed_at:r.completed_at, rejected_at:r.rejected_at, updated_at:r.updated_at,
          public_summary:r.public_summary||'', public_status:publicStatusOf(r) };
      });
      return {ok:true, rows:rows, stats:computeStatsAll(d)};
    },

    getRequest:function(id){
      var d = db(), s = session(); requireSession();
      var r = d.requests.filter(function(x){return x.id===id;})[0];
      if(!r) throw fail('NOT_FOUND','需求不存在');
      if(s && (isAdminEmail(s.email) || s.email===r.applicant_email)){
        var copy = {}; Object.keys(r).forEach(function(k){ copy[k]=r[k]; });
        copy.public_status = publicStatusOf(r);
        return {ok:true, request:copy,
          comments:d.comments.filter(function(c){return c.request_id===id;}),
          attachments:d.attachments.filter(function(a){return a.request_id===id;}),
          history:d.history.filter(function(h){return h.request_id===id;}), full:true};
      }
      return {ok:true, request:publicRowDto(r), comments:[], attachments:[], history:[], full:false};
    },

    createRequest:function(data){
      var s = session(); requireSession();
      /* P0-04 全字段校验 + 空白拒绝 */
      assertEnum(data.dept, DEPTS, 'dept');
      assertEnum(data.tool, TOOLS, 'tool');
      assertEnum(data.type, REQ_TYPES, 'type');
      var title = assertText(data.title,'title',100).trim();
      var problem = assertText(data.problem,'problem',2000);
      var improve = assertText(data.improve,'improve',2000);
      if(!title) throw fail('BAD_REQUEST','title');
      if(!String(problem).trim()) throw fail('BAD_REQUEST','problem');
      if(!String(improve).trim()) throw fail('BAD_REQUEST','improve');
      assertDate(data.due_date, 'due_date');
      var key = assertIdemKey(data.client_request_id);
      var isAdmin = isAdminEmail(s.email);
      /* P1：申请课室须与本人实际课室一致（管理员例外） */
      if(!isAdmin && data.dept !== s.dept) throw fail('FIELD_INVALID:dept_mismatch');
      /* P0-03：受理负责人 = 配置默认（未配置拒绝，不回落申请人） */
      if(!RM_DEMO_CONFIG.defaultAssigneeEmail) throw fail('ASSIGNEE_NOT_CONFIGURED');
      var hash = contentHash({ op:'create', email:s.email, dept:data.dept, tool:data.tool, type:data.type,
        title:title, problem:problem, improve:improve, due_date:data.due_date||'', assignee:RM_DEMO_CONFIG.defaultAssigneeEmail });
      var d = db();
      var ex = idemLookup(d, key, 'create', s, hash);
      if(ex) return {ok:true, id:ex.request_id, duplicate:true, op_id:ex.op_id};
      var id = nextReqId(d);
      /* P1-①：写入经验证的 dept（管理员代课室申请落正确课室；与 GAS v4 一致） */
      var r = { id:id, created_at:nowIso(), applicant_email:s.email, applicant_name:s.name, dept:data.dept,
        tool:data.tool, type:data.type, title:title, problem:problem, improve:improve, due_date:data.due_date||'',
        status:'PENDING', priority:'normal', assignee_email:RM_DEMO_CONFIG.defaultAssigneeEmail,
        assignee_name:RM_DEMO_CONFIG.defaultAssigneeName, expected_date:'', dev_result:'', verify_result:'',
        release_version:'', reject_reason:'', completed_at:'', rejected_at:'', updated_at:nowIso(),
        reopened_count:0, special_hold:false, public_summary:'', public_status:'' };
      d.requests.push(r);
      logHistory(d, r, 'create', '', 'PENDING', '提交申请');
      idemRecord(d, key, 'create', s, hash, id);
      saveDb(d);
      return {ok:true, id:id, row:rowDto(r)};
    },

    getProgress:function(id){
      var d=db(), s=session(); requireSession();
      var r=d.requests.filter(function(x){return x.id===id;})[0];
      if(!r) throw fail('NOT_FOUND','需求不存在');
      var full = !!(s && (isAdminEmail(s.email) || s.email===r.applicant_email));
      if(!full) return {ok:true, full:false, request:publicRowDto(r), progress:[], events:[]};
      var progress=[], events=[];
      d.history.filter(function(h){return h.request_id===id;}).forEach(function(h){
        if(h.action==='progress'){
          var obj=null; try{ obj=JSON.parse(h.reason||''); }catch(e){}
          if(obj && obj.work_date) progress.push({id:h.op_id||'', work_date:obj.work_date, content:obj.content||'', blocker:obj.blocker||'', next:obj.next||'', ts:h.ts, operator_email:h.operator_email, operator_name:h.operator_name});
        } else {
          events.push({id:h.op_id||'', ts:h.ts, operator_email:h.operator_email, operator_name:h.operator_name, action:h.action, from_status:h.from_status, to_status:h.to_status, reason:h.reason||''});
        }
      });
      progress.sort(function(a,b){ return String(b.work_date).localeCompare(String(a.work_date)) || String(b.ts).localeCompare(String(a.ts)); });
      events.sort(function(a,b){ return String(a.ts).localeCompare(String(b.ts)); });
      var copy={}; Object.keys(r).forEach(function(k){ copy[k]=r[k]; });
      return {ok:true, full:true, user:{email:s.email, name:s.name, is_admin:isAdminEmail(s.email)}, request:copy, progress:progress, events:events};
    },

    addProgress:function(requestId, data, clientKey){
      var d=db(), s=requireRmAdmin();
      var r=d.requests.filter(function(x){return x.id===requestId;})[0];
      if(!r) throw fail('NOT_FOUND','需求不存在');
      data=data||{};
      var workDate=String(data.work_date||'').trim()||jstTodayYmd();
      if(!/^\d{4}-\d{2}-\d{2}$/.test(workDate)) throw fail('FIELD_INVALID','work_date');
      if(workDate>jstTodayYmd()) throw fail('FIELD_INVALID:work_date_future','未来日の作業日は指定できません');
      var content=assertText(data.content||'','content',2000).trim();
      if(!content) throw fail('BAD_REQUEST','content');
      var blocker=assertText(data.blocker||'','blocker',1000).trim();
      var next=assertText(data.next||'','next',1000).trim();
      var key=assertIdemKey(clientKey);
      var hash=contentHash({op:'progress', email:s.email, request_id:requestId, work_date:workDate, content:content, blocker:blocker, next:next});
      var ex=idemLookup(d,key,'progress',s,hash);
      if(ex) return {ok:true, duplicate:true, op_id:ex.op_id, entry:null};
      var opId='OP-DEMO-'+uid();
      var entry={id:opId, work_date:workDate, content:content, blocker:blocker, next:next, ts:nowIso(), operator_email:s.email, operator_name:s.name};
      d.history.push({request_id:requestId, ts:entry.ts, operator_email:s.email, operator_name:s.name, from_status:'', to_status:'', action:'progress', reason:JSON.stringify({v:1, work_date:workDate, content:content, blocker:blocker, next:next}), op_id:opId});
      r.updated_at=entry.ts;
      idemRecord(d,key,'progress',s,hash,requestId);
      saveDb(d);
      return {ok:true, entry:entry, op_id:opId};
    },

    addComment:function(requestId, body, clientKey){
      var d = db(), s = session(); requireSession();
      var text = assertText(body,'body',2000).trim();
      if(!text) throw fail('BAD_REQUEST','body');
      var key = assertIdemKey(clientKey);   /* P0-02：必填（与 GAS v4 一致） */
      var hash = contentHash({op:'comment', email:s.email, request_id:requestId, body:text});
      var ex = idemLookup(d, key, 'comment', s, hash);
      if(ex) return {ok:true, duplicate:true, comment_id:ex.request_id, op_id:ex.op_id};
      var r = d.requests.filter(function(x){return x.id===requestId;})[0];
      if(!r) throw fail('NOT_FOUND','需求不存在');
      if(!isAdminEmail(s.email) && s.email!==r.applicant_email) throw fail('FORBIDDEN','仅申请人本人或管理员可补充');
      var cid = uid();
      d.comments.push({id:cid, request_id:requestId, ts:nowIso(), author_email:s.email, author_name:s.name,
        role:(isAdminEmail(s.email)?'admin':'user'), body:text});
      r.updated_at = nowIso();
      idemRecord(d, key, 'comment', s, hash, cid);
      saveDb(d);
      return {ok:true, comment_id:cid};
    },

    registerAttachment:function(requestId, data, clientKey){
      var d = db(), s = session(); requireSession();
      var v = validateBoxUrl(data.url);
      if(!v.ok) throw fail('BAD_URL','Box 链接校验失败：'+v.reason);
      var originalName = assertText(data.original_name||'','original_name',120);
      var size = assertText(data.size||'','size',30);
      var note = assertText(data.note||'','note',200);
      var key = assertIdemKey(clientKey);   /* P0-02：必填 */
      var hash = contentHash({op:'attach', email:s.email, request_id:requestId, url:v.url,
        original_name:originalName, size:size, note:note});
      var ex = idemLookup(d, key, 'attach', s, hash);
      if(ex) return {ok:true, duplicate:true, attachment_id:ex.request_id, op_id:ex.op_id};
      var r = d.requests.filter(function(x){return x.id===requestId;})[0];
      if(!r) throw fail('NOT_FOUND','需求不存在');
      if(!isAdminEmail(s.email) && s.email!==r.applicant_email) throw fail('FORBIDDEN','仅申请人本人或管理员可登记附件');
      var aid = uid();
      d.attachments.push({id:aid, request_id:requestId, storage_mode:'BOX_LINK', url:v.url,
        original_name:originalName, size:size, note:note,
        registered_by:s.email, registered_at:nowIso(), retention_until:'', status:'registered',
        deleted_at:'', deleted_by:'', delete_method:''});
      r.updated_at = nowIso();
      idemRecord(d, key, 'attach', s, hash, aid);
      saveDb(d);
      return {ok:true, attachment_id:aid};
    },

    adminAction:function(requestId, op, payload, clientKey){
      var d = db(), s = requireRmAdmin();
      var r = d.requests.filter(function(x){return x.id===requestId;})[0];
      if(!r) throw fail('NOT_FOUND','需求不存在');
      var payload = payload || {};
      var reason = String(payload.reason||'');
      assertText(reason,'reason',1000);
      var key = assertIdemKey(clientKey);   /* P0-02：全分支必填（与 GAS v4 一致） */

      /* cell_change 类：独立幂等（op_kind = 操作名）；同键同内容 duplicate */
      function cellChange(kind, cellSet, action, histReason){
        var hash = contentHash({op:kind, email:s.email, request_id:requestId, payload:payload});
        var ex = idemLookup(d, key, kind, s, hash);
        if(ex) return {ok:true, duplicate:true, op_id:ex.op_id};
        logHistory(d, r, action, r.status, r.status, histReason);
        Object.keys(cellSet).forEach(function(k){ r[k] = cellSet[k]; });
        r.updated_at = nowIso();
        idemRecord(d, key, kind, s, hash, requestId);
        saveDb(d); return {ok:true};
      }

      /* P0-03：公开状态独立设置（粗粒度标签；空=恢复默认派生） */
      if(op==='public_status'){
        var ps = (payload.public_status!=null) ? String(payload.public_status) : '';
        if(ps && PUBLIC_STATUS.indexOf(ps) < 0) throw fail('FIELD_INVALID:public_status');
        return cellChange('public_status', {public_status: ps}, 'public_status', ps ? '设置公开状态:'+ps : '恢复默认公开状态');
      }
      /* P0-03：公开摘要独立设置（他人可见概要，最长 200 字） */
      if(op==='public_summary'){
        var summary = (payload.public_summary!=null) ? assertText(payload.public_summary,'public_summary',200).trim() : '';
        return cellChange('public_summary', {public_summary: summary}, 'public_summary', summary ? '设置公开摘要' : '清空公开摘要');
      }

      if(op==='priority'){
        assertEnum(payload.level, ['high','normal','low'], 'priority');
        return cellChange('priority', {priority: payload.level}, 'priority', reason||'调整优先级');
      }
      if(op==='expected_date'){
        assertDate(payload.date, 'expected_date');
        return cellChange('expected_date', {expected_date: payload.date}, 'expected_date', reason||'登记预计对应日期');
      }
      if(op==='special_hold'){
        var on = !!payload.on;
        return cellChange('special_hold', {special_hold: on}, 'special_hold', reason||(on?'设置特殊保留':'取消特殊保留'));
      }

      /* 状态迁移统一（P1-03） */
      var target;
      if(op==='accept') target='ACCEPTED';
      else if(op==='need_info') target='NEED_INFO';
      else if(op==='reject') target='REJECTED';
      else if(op==='reopen') target='PENDING';
      else if(op==='transition') target=String(payload.to||'');
      else throw fail('BAD_OP','未知操作: '+op);
      if(!STATUS[target]) throw fail('FIELD_INVALID','目标状态非法');
      if(!ALLOWED_TRANSITIONS[r.status] || ALLOWED_TRANSITIONS[r.status].indexOf(target)<0)
        throw fail('BAD_STATE','非法状态迁移: '+r.status+' → '+target);
      if(op==='reject' && !reason) throw fail('REASON_REQUIRED','不受理必须填写理由');
      if(op==='need_info' && !reason) throw fail('REASON_REQUIRED','要求补充必须填写说明');
      if(op==='reopen' && !reason) throw fail('REASON_REQUIRED','重新开启必须填写理由');
      if(op==='transition' && target!=='ACCEPTED' && !reason) throw fail('REASON_REQUIRED','状态变更必须填写理由');

      /* P0-02：哈希覆盖附带字段（与 GAS v4 一致：同键异内容 → 冲突） */
      var extraCells = {};
      ['public_summary','dev_result','verify_result','release_version','expected_date'].forEach(function(k){
        if(payload[k] != null) extraCells[k] = payload[k];
      });
      var hash = contentHash({op:'admin', email:s.email, request_id:requestId, op:op, to:target, reason:reason,
        extra:extraCells});
      var ex = idemLookup(d, key, 'admin', s, hash);
      if(ex) return {ok:true, duplicate:true, status:target, op_id:ex.op_id, row:rowDto(r)};

      var from = r.status;
      if(payload.expected_status && String(payload.expected_status)!==String(from)) throw fail('STATE_CONFLICT:'+from,'状態が変更されています');
      r.status = target;
      if(target==='DONE') r.completed_at = nowIso();        /* P1-01 */
      /* P1-③：REJECTED 写入拒绝理由（与 GAS v4 一致） */
      if(target==='REJECTED'){ r.rejected_at = nowIso(); r.reject_reason = reason||''; }
      if(target==='PENDING'){
        r.reopened_count = (r.reopened_count||0)+1;
        /* reopen 清空完成/不受理日期与拒绝理由（与 GAS v4 一致） */
        if(from==='DONE') r.completed_at = '';
        if(from==='REJECTED'){ r.rejected_at = ''; r.reject_reason = ''; }
      }
      if(target==='DEVELOPING' && payload.dev_result) r.dev_result = assertText(payload.dev_result,'dev_result',2000);
      if(target==='VERIFYING' && payload.verify_result) r.verify_result = assertText(payload.verify_result,'verify_result',2000);
      if(target==='RELEASED' && payload.release_version) r.release_version = assertText(payload.release_version,'release_version',40);
      if(target==='ACCEPTED' && payload.expected_date) r.expected_date = assertDate(payload.expected_date,'expected_date');
      /* P0-03：受理时可同时设置公开摘要 */
      if(target==='ACCEPTED' && payload.public_summary) r.public_summary = assertText(payload.public_summary,'public_summary',200).trim();
      logHistory(d, r, 'transition', from, target, reason);
      idemRecord(d, key, 'admin', s, hash, requestId);
      saveDb(d);
      r.status = target;
      var payloadOut = {ok:true, status:target, updated_at:r.updated_at, row:rowDto(r)};
      saveDb(d);
      return payloadOut;
    },

    deleteAttachmentReg:function(attId, method, clientKey){
      var d = db(), s = requireRmAdmin();
      var key = assertIdemKey(clientKey);   /* P0-02：必填 */
      var a = d.attachments.filter(function(x){return x.id===attId;})[0];
      if(!a) throw fail('NOT_FOUND','附件不存在');
      if(a.status==='admin_deleted') throw fail('ALREADY_DELETED','重复登记不覆盖首次删除历史');
      var r = d.requests.filter(function(x){return x.id===a.request_id;})[0];
      if(!r) throw fail('NOT_FOUND','需求不存在');
      var hash = contentHash({op:'attach_delete', email:s.email, attachment_id:attId, method:method||'手动清理登记'});
      var ex = idemLookup(d, key, 'attach_delete', s, hash);
      if(ex) return {ok:true, duplicate:true, op_id:ex.op_id};
      /* 与 GAS v4 同判定：未知状态/未完了/特殊保留/无效日期/无效保留期限/异常天数一律拒绝 */
      if(a.status !== 'registered') throw fail('FIELD_INVALID:attachment_status','未知附件状态');
      if(!STATUS[r.status]) throw fail('FIELD_INVALID:status','未知需求状态');
      if(OPEN_STATUSES.indexOf(r.status)>=0) throw fail('CLEANUP_NOT_ALLOWED','未完了需求');
      if(r.special_hold) throw fail('CLEANUP_NOT_ALLOWED','特殊保留');
      var st = d.settings||{};
      var base = (r.status==='DONE')?r.completed_at:r.rejected_at;
      if(!base || isNaN(Date.parse(base))) throw fail('CLEANUP_NOT_ALLOWED','无效清理基准日期');
      var daysRaw = (r.status==='DONE')?st.retention_done_days:st.retention_rejected_days;
      var days = (daysRaw==null || String(daysRaw).trim()==='') ? ((r.status==='DONE')?30:7) : strictInt(daysRaw);
      if(!(days>=1 && days<=365)) throw fail('CLEANUP_NOT_ALLOWED','保留天数设置异常('+String(daysRaw)+')');
      if(a.retention_until){
        var ru = Date.parse(a.retention_until);
        if(isNaN(ru)) throw fail('CLEANUP_NOT_ALLOWED','无效保留期限');
        if(ru > Date.now()) throw fail('CLEANUP_NOT_ALLOWED','保留期限内');
      }
      if(Date.now() < new Date(base).getTime()+days*86400000) throw fail('CLEANUP_NOT_ALLOWED','未过保留期('+days+'天)');
      a.status='admin_deleted'; a.deleted_at=nowIso();
      a.deleted_by=s.email; a.delete_method=method||'手动清理登记';
      r.updated_at = nowIso();   /* P1-③：附件变更触碰 updated_at */
      d.history.push({request_id:a.request_id, ts:nowIso(), operator_email:s.email,
        operator_name:s.name, from_status:r.status, to_status:r.status,
        action:'attach_cleanup', reason:'附件清理登记：'+(method||'手动清理登记')});
      idemRecord(d, key, 'attach_delete', s, hash, attId);
      saveDb(d); return {ok:true};
    },
    extendRetention:function(attId, days, clientKey){
      var d = db(), s = requireRmAdmin();
      var key = assertIdemKey(clientKey);   /* P0-02：必填；同键重复延期仅一次 */
      var n = strictInt(days);
      if(isNaN(n) || n<1 || n>365) throw fail('FIELD_INVALID','天数非法');
      var a = d.attachments.filter(function(x){return x.id===attId;})[0];
      if(!a) throw fail('NOT_FOUND','附件不存在');
      var hash = contentHash({op:'attach_extend', email:s.email, attachment_id:attId, days:n});
      var ex = idemLookup(d, key, 'attach_extend', s, hash);
      if(ex) return {ok:true, duplicate:true, op_id:ex.op_id};
      /* 已登记删除的附件禁止延期 */
      if(a.status==='admin_deleted') throw fail('ALREADY_DELETED','已删除附件不可延期');
      if(a.status !== 'registered') throw fail('FIELD_INVALID:attachment_status','未知附件状态');
      /* 无效保留期限不得作为延期基准（fail-closed） */
      if(a.retention_until && isNaN(Date.parse(a.retention_until))) throw fail('FIELD_INVALID','无效保留期限');
      var r = d.requests.filter(function(x){return x.id===a.request_id;})[0];
      if(r) r.updated_at = nowIso();   /* P1-③：附件变更触碰 updated_at */
      var base = (a.retention_until && new Date(a.retention_until)>new Date()) ? new Date(a.retention_until) : new Date();
      a.retention_until = new Date(base.getTime()+n*86400000).toISOString();
      d.history.push({request_id:a.request_id, ts:nowIso(), operator_email:s.email,
        operator_name:s.name, from_status:(r?r.status:''), to_status:(r?r.status:''), action:'attach_extend',
        reason:'附件保留期限延长 '+n+' 天'});
      idemRecord(d, key, 'attach_extend', s, hash, attId);
      saveDb(d); return {ok:true, retention_until:a.retention_until};
    },
    extendRetention:function(attId, days){
      var d = db(); requireRmAdmin();
      var n = strictInt(days);
      if(isNaN(n) || n<1 || n>365) throw fail('FIELD_INVALID','天数非法');
      var a = d.attachments.filter(function(x){return x.id===attId;})[0];
      if(!a) throw fail('NOT_FOUND','附件不存在');
      /* P0-06：已登记删除的附件禁止延期 */
      if(a.status==='admin_deleted') throw fail('ALREADY_DELETED','已删除附件不可延期');
      var base = (a.retention_until && new Date(a.retention_until)>new Date()) ? new Date(a.retention_until) : new Date();
      a.retention_until = new Date(base.getTime()+n*86400000).toISOString();
      d.history.push({request_id:a.request_id, ts:nowIso(), operator_email:server.session().email,
        operator_name:server.session().name, from_status:'', to_status:'', action:'attach_extend',
        reason:'附件保留期限延长 '+n+' 天'});
      saveDb(d); return {ok:true};
    },

    cleanupCandidates:function(){
      var d = db();
      var st = d.settings||{};
      var doneDays = (st.retention_done_days==null || String(st.retention_done_days).trim()==='')?30:strictInt(st.retention_done_days);
      var rejDays = (st.retention_rejected_days==null || String(st.retention_rejected_days).trim()==='')?7:strictInt(st.retention_rejected_days);
      var now = Date.now();
      var list = [], invalid = [];
      d.attachments.forEach(function(a){
        if(a.status!=='registered'){
          if(a.status!=='admin_deleted') invalid.push({attachment_id:a.id, reason:'未知附件状态('+a.status+')'});
          return;
        }
        var r = d.requests.filter(function(x){return x.id===a.request_id;})[0];
        if(!r){ invalid.push({attachment_id:a.id, reason:'需求不存在'}); return; }
        if(!STATUS[r.status]){ invalid.push({attachment_id:a.id, reason:'未知需求状态'}); return; }
        if(r.special_hold) return;
        if(OPEN_STATUSES.indexOf(r.status)>=0) return;
        var base = (r.status==='DONE')?r.completed_at:(r.status==='REJECTED')?r.rejected_at:'';
        if(!base || isNaN(Date.parse(base))){ invalid.push({attachment_id:a.id, reason:'无效清理基准日期'}); return; }
        /* P0-04：无效保留期限不进正常清单（异常报告） */
        if(a.retention_until){
          var ru = Date.parse(a.retention_until);
          if(isNaN(ru)){ invalid.push({attachment_id:a.id, reason:'无效保留期限'}); return; }
          if(ru > now) return;
        }
        var days = (r.status==='DONE')?doneDays:rejDays;
        if(!(days>=1 && days<=365)){ invalid.push({attachment_id:a.id, reason:'保留天数设置异常'}); return; }
        if((now - new Date(base).getTime()) >= days*86400000){
          list.push({attachment:{ id:a.id, request_id:a.request_id, url:a.url, original_name:a.original_name,
              size:a.size, status:a.status, retention_until:a.retention_until },
            reason:(r.status==='DONE'?'完了需求 '+days+' 天后待清理（按 completed_at）':'不受理需求 '+days+' 天后待清理（按 rejected_at）')});
        }
      });
      return {ok:true, rows:list, settings:st, invalid:invalid};
    },
    updateSettings:function(patch, clientKey){
      var d = db(), s = requireRmAdmin();
      if(!patch) return {ok:true, settings:d.settings||{}};
      var plan = [];
      if(patch.retention_done_days!=null){ var v=strictInt(patch.retention_done_days); if(!(v>=1&&v<=365)) throw fail('FIELD_INVALID','参数非法'); plan.push(['retention_done_days',v]); }
      if(patch.retention_rejected_days!=null){ var v2=strictInt(patch.retention_rejected_days); if(!(v2>=1&&v2<=365)) throw fail('FIELD_INVALID','参数非法'); plan.push(['retention_rejected_days',v2]); }
      if(!plan.length) return {ok:true, settings:d.settings||{}};
      var key = assertIdemKey(clientKey);   /* P0-02：必填 */
      var norm = {}; plan.forEach(function(p){ norm[p[0]]=p[1]; });
      var hash = contentHash({op:'settings', email:s.email, patch:norm});
      var ex = idemLookup(d, key, 'settings', s, hash);
      if(ex) return {ok:true, duplicate:true, op_id:ex.op_id, settings:d.settings||{}};
      if(!d.settings) d.settings={};
      plan.forEach(function(p){ d.settings[p[0]]=p[1]; });
      idemRecord(d, key, 'settings', s, hash, '');
      saveDb(d); return {ok:true, settings:d.settings};
    },

    listNotes:function(){
      var d = db();
      return {ok:true, rows:d.notes.slice().sort(function(a,b){ return String(b.published_at).localeCompare(String(a.published_at)); })};
    },
    publishNote:function(data, clientKey){
      var d = db(), s = requireRmAdmin();
      assertEnum(data.tool, TOOLS, 'tool');
      assertEnum(data.update_type, Object.keys(UPDATE_TYPES), 'update_type');
      assertText(data.version||'','version',40);
      var summary = assertText(data.summary,'summary',1500).trim();
      if(!summary) throw fail('BAD_REQUEST','更新摘要必填');
      if(data.request_id) assertText(data.request_id,'request_id',32);
      var key = assertIdemKey(clientKey);   /* P0-02：必填 */
      /* P1-③：公告与需求关联存在性校验（与 GAS v4 一致） */
      if(data.request_id && !d.requests.filter(function(x){return x.id===data.request_id;})[0])
        throw fail('NOT_FOUND','关联需求不存在:'+data.request_id);
      var hash = contentHash({op:'publish', email:s.email, tool:data.tool, update_type:data.update_type,
        version:String(data.version||''), summary:summary, request_id:String(data.request_id||''), tool_href:String(data.tool_href||'')});
      var ex = idemLookup(d, key, 'publish', s, hash);
      if(ex) return {ok:true, duplicate:true, note_id:ex.request_id, op_id:ex.op_id};
      var nid = uid();
      d.notes.push({id:nid, published_at:nowIso(), tool:data.tool, update_type:data.update_type,
        version:String(data.version||''), summary:summary, request_id:String(data.request_id||''),
        publisher:s.name, publisher_email:s.email, tool_href:String(data.tool_href||''), migrated:false});
      idemRecord(d, key, 'publish', s, hash, nid);
      saveDb(d); return {ok:true, note_id:nid};
    },

    resetDemo:function(){ localStorage.removeItem(DEMO_KEY); return {ok:true}; }
  };
  return api;
})();

/* ==================== GAS 适配层（P0-01：异步、失败禁止回落 DEMO） ==================== */

/* ==================== 门户会话生命周期（NO003-D-FIX1 P0-02） ====================
   问题：state.token 会继续保留初始化时的旧 token —— 其他标签页退出门户 / 切换账号 /
   qc_session 被删除或替换后，本页仍带着旧身份继续真实操作与展示受限数据。
   对策：
     · 每次 GAS 请求前核对「当前门户会话来源」与 state.token 是否一致（SHARED_SECRET）；
     · storage / visibilitychange / focus 触发复检；
     · 身份变化 → hardReset：作废在途响应 + 清空全部受限缓存 + 停止真实操作 + STOP 提示。 */
function readPortalSession(){
  try{
    var raw = localStorage.getItem('qc_session');
    if(!raw) return null;
    var o = JSON.parse(raw);
    return (o && o.token) ? o : null;
  }catch(e){ return null; }
}
function currentPortalToken(){
  var o = readPortalSession();
  return o ? String(o.token) : null;
}
/* 当前会话是否已偏移（仅 SHARED_SECRET：门户会话是唯一凭据来源） */
function sessionDrift(){
  if(state.backend !== 'GAS' || !state.token) return false;
  if(state.authMode !== 'SHARED_SECRET') return false;
  var cur = currentPortalToken();
  return (!cur || cur !== state.token);
}
function setAdminVisibility(on){
  var ta = document.getElementById('rmTabAdmin');
  if(ta) ta.hidden = !on;                 /* 双向更新：权限被取消时必须隐藏 */
  if(!on && state.tab === 'admin'){ state.tab = 'list'; }
}
/* NO003-D-FIX2（P0-04-5）：清除全部操作目标引用与表单内容。
   这些全局变量（adminTargetId / attachKey / commentKey / newFormKey …）一旦残留，
   旧身份的回调就会对着新身份的页面继续操作。 */
function clearActionTargets(){
  try{ adminTargetId = null; adminOp = null; adminRequest = null; }catch(e){}
  try{ adminKey = null; adminKeySig = null; }catch(e){}
  try{ attachKey = null; attachKeyTarget = null; }catch(e){}
  try{ commentKey = null; commentKeyTarget = null; }catch(e){}
  newFormKey = null; noteKey = null;
  submitAttach.busy = false; submitComment.busy = false; submitAdmin.busy = false; submitNote.busy = false;
  try{ currentDetailId = null; state.currentDetailId = null; }catch(e){}
  try{ actionKeyMap = {}; }catch(e){}
  ['rmNewForm','rmAdminForm','rmNoteForm'].forEach(function(id){
    var form = document.getElementById(id); if(form) form.reset();
  });
  var adminFields = document.getElementById('rmAdminFields');
  if(adminFields) adminFields.textContent = '';
  ['rmCommentBody','rmAttachUrl','rmAttachNote','rmAdminNote','rmNoteBody','rmNoteTitle']
    .forEach(function(id){ var el = document.getElementById(id); if(el) el.value = ''; });
  ['rmAttachFile','rmAttachMethod'].forEach(function(id){
    var el = document.getElementById(id);
    if(!el) return;
    if(el.tagName === 'SELECT'){ el.selectedIndex = 0; } else { el.value = ''; }
  });
}
/* NO003-D-FIX2（P0-04-3）：撤权清理 —— 管理员专属 DOM / 详情 / 弹窗 / 缓存全部作废。
   权限安全优先于 formBusy：即使正在编辑也必须清除已无权查看的数据。 */
function revokeAdminSurfaces(reason){
  state.gen++;
  state.renderSeq++; state.detailSeq++;
  invalidateAll();
  state.rowMap = null; state.adminSettings = null;
  state.bucket = ''; state.monthDone = false; state.filter = {};
  setTabBadge('tabBadgeList', 0); setTabBadge('tabBadgeMine', 0); setTabBadge('tabBadgeHistory', 0);
  renderStats([]);
  state.tab = 'list';
  setAdminVisibility(false);
  /* 管理员页内容、行内详情、详情弹窗一律清空（不是只隐藏按钮） */
  var lv = document.getElementById('rmListView');
  if(lv) lv.innerHTML = '';
  var ir = document.getElementById('rmInlineRow');
  if(ir && ir.parentNode) ir.parentNode.removeChild(ir);
  state.inlineId = null;
  var db = document.getElementById('rmDetailBody'); if(db) db.innerHTML = '';
  ['rmAdminOverlay','rmNoteOverlay','rmAttachOverlay','rmCommentOverlay','rmDetailOverlay','rmNewOverlay']
    .forEach(function(id){ closeModal(id); });
  clearActionTargets();
  invalidateNotes();
  var em = document.getElementById('rmEmpty'); if(em) em.hidden = true;
  if(reason) setGasError('权限已变更：' + reason + '。管理员专属内容已清除。');
}
/* 身份变化 / 会话失效：清空一切受限数据并停止真实操作（不保留旧数据） */
function hardReset(reason){
  if(state._resetting) return;
  state._resetting = true;
  try{
    if(state.refreshTimer){ clearInterval(state.refreshTimer); state.refreshTimer = null; }
    if(sessionProbeInterval){ clearInterval(sessionProbeInterval); sessionProbeInterval = null; }
    if(sessionProbeTimer){ clearTimeout(sessionProbeTimer); sessionProbeTimer = null; }
    /* 代次 +1：所有在途响应（包括尚未返回的 rmInit）立即作废 */
    state.gen++;
    state.renderSeq++; state.detailSeq++; state.loadSeq++;
    state.user = null; state.token = null; state.cfg = null;
    state.allRows = null; state.allStats = null; state.rowMap = null; state.adminSettings = null;
    state.notes = null; state.notesLoadedAt = 0; state.notesPromise = null; state.notesSeq++;
    state.inlineId = null; state.currentDetailId = null;
    state.loadedAt = 0; state.loadPromise = null; state.stale = false;
    state.monthDone = false; state.filter = {}; state.bucket = '';
    ['rmDetailOverlay','rmNewOverlay','rmAttachOverlay','rmCommentOverlay','rmAdminOverlay','rmNoteOverlay']
      .forEach(function(id){ closeModal(id); });
    /* 隐藏的详情 DOM 也必须移除（不是只关弹窗） */
    var ir = document.getElementById('rmInlineRow');
    if(ir && ir.parentNode) ir.parentNode.removeChild(ir);
    var db = document.getElementById('rmDetailBody'); if(db) db.innerHTML = '';
    var dt = document.getElementById('rmDetailTitle'); if(dt) dt.textContent = '需求详情';
    var lv = document.getElementById('rmListView'); if(lv) lv.innerHTML = '';
    var em = document.getElementById('rmEmpty'); if(em) em.hidden = true;
    setTabBadge('tabBadgeList', 0); setTabBadge('tabBadgeMine', 0); setTabBadge('tabBadgeHistory', 0);
    renderStats([], { active:0, released:0, closed:0, openAll:0, doneMonth:0 });
    setAdminVisibility(false);
    state.tab = 'list';
    clearActionTargets();                              /* 表单内容 + 全部目标引用 */
    var mt = document.getElementById('rmModeText');
    if(mt && state.backend === 'GAS') mt.textContent = 'STOP（会话已失效）';
    setGasError('会话已失效：' + reason + '。已停止真实操作并清除本页受限数据，请重新登录门户后刷新本页。');
    showLoginPanel(reason);
  } finally { state._resetting = false; }
}
/* 统一鉴权失败处理：SHARED 模式下任何 401 都按「门户会话失效」处理（不保留旧数据） */
function onAuthFailure(msg){
  if(state.authMode === 'SHARED_SECRET'){ hardReset(msg || '门户会话已失效或账号权限已变更'); }
  else { showLoginPanel(msg || '会话已失效，请重新登录'); }
}
/* 事件驱动复检（storage / 可见性 / 聚焦）；同一轮合并，避免抖动 */
var SESSION_PROBE_MS = 30000;
var sessionProbeTimer = null, sessionProbeInterval = null, sessionProbeInFlight = null;
var sessionProbeAt = 0, sessionProofAt = 0, sessionLoadStartedAt = 0;
function scheduleSessionProbe(periodic){
  if(sessionProbeTimer) return;
  sessionProbeTimer = setTimeout(function(){
    sessionProbeTimer = null;
    if(state.backend !== 'GAS' || !state.token) return;
    if(sessionDrift()){ hardReset('门户会话已变更（其他标签页退出或切换账号）'); return; }
    var now = Date.now();
    if(sessionProbeInFlight || now - sessionProbeAt < SESSION_PROBE_MS) return;
    // A recent identity snapshot or a just-started refresh already checks authorization.
    if(periodic === true && (now - sessionProofAt < SESSION_PROBE_MS ||
      (state.loadPromise && now - sessionLoadStartedAt < 1000))) return;
    sessionProbeAt = now;
    var gen = state.gen;
    var request = gasAdapter.session(state.token).then(function(res){
      if(gen !== state.gen) return;
      if(!res || res.ok !== true || !res.user){ onAuthFailure('门户会话已失效（服务端复检）'); return; }
      if(res.auth_mode && res.auth_mode !== state.authMode){ hardReset('服务端鉴权模式已变更'); return; }
      if(state.user && res.user.email !== state.user.email){ hardReset('服务端身份已变更'); return; }
      sessionProofAt = Date.now();
      var wasAdmin = !!(state.user && state.user.is_admin);
      var nowAdmin = !!res.user.is_admin;
      state.user = res.user;
      if(wasAdmin === nowAdmin) return;
      setAdminVisibility(nowAdmin);
      if(wasAdmin){
        revokeAdminSurfaces('管理员权限已被取消');
        return refreshNow(false);
      }
      return refreshNow(false);
    }).catch(function(e){
      if(gen === state.gen && apiErr(e) === 'AUTH'){ onAuthFailure('门户会话已失效（服务端复检）'); }
    }).finally(function(){
      if(sessionProbeInFlight === request) sessionProbeInFlight = null;
    });
    sessionProbeInFlight = request;
  }, 350);
}
function bindSessionWatchers(){
  window.addEventListener('storage', function(e){
    if(e && e.key && e.key !== 'qc_session') return;
    if(sessionDrift()){ hardReset('门户会话已变更（其他标签页退出或切换账号）'); return; }
    scheduleSessionProbe();
  });
  document.addEventListener('visibilitychange', function(){
    if(document.visibilityState === 'visible') scheduleSessionProbe();
  });
  window.addEventListener('focus', scheduleSessionProbe);
  sessionProbeInterval = setInterval(function(){
    if(document.visibilityState === 'visible') scheduleSessionProbe(true);
  }, SESSION_PROBE_MS);
}

function gasCall(action, payload){
  /* NO003-D-FIX1：真实操作前核实会话来源（SHARED_SECRET 用户每次请求都核对） */
  if(sessionDrift()){
    hardReset('门户会话已变更（登录来源不再匹配）');
    return Promise.reject({ code:'SESSION_CHANGED', msg:'会话已变更' });
  }
  /* NO003-D-FIX2（P0-04-2）：捕获不可变的会话代次。身份被清除/替换后（hardReset、切换账号、
     权限撤销），所有在途响应一律作废 —— 绝不用旧身份的响应回填新身份页面。 */
  var gen = state.gen;
  function assertCurrent(){
    if(gen !== state.gen) throw {code:'SESSION_STALE', msg:'会话代次已变更，响应作废'};
    if(sessionDrift()){
      hardReset('门户会话已变更（响应已丢弃）');
      throw {code:'SESSION_CHANGED', msg:'会话已变更'};
    }
  }
  var url = gasUrl();
  return fetch(url, { method:'POST', headers:{'Content-Type':'text/plain;charset=UTF-8'},
    body: JSON.stringify(Object.assign({action:action}, payload||{})),
    signal: action === 'rmSession' ? AbortSignal.timeout(20000) : undefined })
  .then(function(resp){
    if(!resp.ok) throw {code:'HTTP_'+resp.status, msg:'GAS HTTP '+resp.status};
    return resp.text();
  })
  .then(function(text){
    /* 代次已变 → 该响应属于旧身份，直接丢弃（不解析、不触发任何副作用） */
    assertCurrent();
    var out;
    try{ out = JSON.parse(text); }catch(e){ throw {code:'BAD_RESPONSE', msg:'GAS 响应非 JSON'}; }
    /* 服务端判定会话失效（过期 / 账号被删 / 权限变更）→ 清空受限数据并停止操作 */
    if(out && out.ok === false && (out.error === 'UNAUTHORIZED' || out.error === 'AUTH_NOT_CONFIGURED')){
      onAuthFailure('门户会话已失效（' + out.error + '）');
    } else if(out && out.ok === false && out.error === 'AUTH_UNAVAILABLE'){
      setGasError('认证服务暂不可用（fail-closed）：未授权任何业务数据访问，请稍后重试。');
    }
    return out;
  })
  .catch(function(e){
    if(apiErr(e) === 'SESSION') throw e;
    assertCurrent();
    if(e && e.code) throw e;
    throw {code:'NETWORK', msg:'GAS 不可达（网络错误）'};
  });
}
/* token 来源：模式决定唯一来源。
   NO003-D（P0-01）：SHARED_SECRET 只认门户会话 qc_session。
   旧实现先读 rm_session，导致「模式切换后残留的模块旧会话」优先覆盖门户会话
   （门户已登出仍拿旧 rm_session 反复重试，且与「统一门户登录」口径冲突）。 */
function readStoredToken(authMode){
  var keys = (authMode === 'INDEPENDENT') ? ['rm_session'] : ['qc_session'];
  for(var i=0;i<keys.length;i++){
    try{
      var raw = localStorage.getItem(keys[i]);
      if(raw){
        var obj = JSON.parse(raw);
        if(obj && obj.token) return {token:obj.token, source:keys[i]};
      }
    }catch(e){}
  }
  return null;
}
/* 初始化时未知 auth_mode：按「门户优先」顺序尝试候选（SHARED 语义优先于模块旧会话） */
function tokenCandidates(){
  var out = [];
  ['qc_session', 'rm_session'].forEach(function(k){
    try{
      var raw = localStorage.getItem(k);
      if(!raw) return;
      var obj = JSON.parse(raw);
      if(obj && obj.token) out.push({ token: obj.token, source: k });
    }catch(e){}
  });
  return out;
}
var gasAdapter = {
  session: function(token){ return gasCall('rmSession', {token:token}); },
  /* NO003-D（P1-05）：统一初始化 —— 一次往返拿 user + config + rows + stats */
  init: function(token){ return gasCall('rmInit', {token:token}); },
  sendCode: function(email){ return gasCall('rmSendCode', {email:email}); },
  login: function(email, code){ return gasCall('rmLogin', {email:email, code:code}); },
  logout: function(token){ return gasCall('rmLogout', {token:token}); },
  list: function(token){ return gasCall('rmList', {token:token}); },
  get: function(token, id){ return gasCall('rmGet', {token:token, request_id:id}); },
  create: function(token, data){ return gasCall('rmCreate', Object.assign({token:token}, data)); },
  comment: function(token, id, body, key){ return gasCall('rmComment', {token:token, request_id:id, body:body, client_request_id:key||''}); },
  attach: function(token, id, data, key){ return gasCall('rmAttach', Object.assign({request_id:id}, data, {token:token, client_request_id:key||''})); },
  admin: function(token, id, op, payload, key){ return gasCall('rmAdmin', {token:token, request_id:id, op:op, payload:payload||{}, client_request_id:key||''}); },
  attachDelete: function(token, attId, method, key){ return gasCall('rmAttachDelete', {token:token, attachment_id:attId, method:method, client_request_id:key||''}); },
  attachExtend: function(token, attId, days, key){ return gasCall('rmAttachExtend', {token:token, attachment_id:attId, days:days, client_request_id:key||''}); },
  cleanup: function(token){ return gasCall('rmCleanup', {token:token}); },
  settings: function(token, patch, key){ return gasCall('rmSettings', {token:token, patch:patch, client_request_id:key||''}); },
  notes: function(token){ return gasCall('rmNotes', {token:token}); },
  publish: function(token, data, key){ return gasCall('rmPublish', Object.assign({token:token}, data, {client_request_id:key||''})); },
  retryNotify: function(token, eventIds, key){ return gasCall('rmRetryNotify', {token:token, event_ids:eventIds||null, client_request_id:key||''}); },
  configCheck: function(){ return gasCall('rmConfigCheck', {}); },
  getProgress: function(token, id){ return gasCall('rmGetProgress', {token:token, request_id:id}); },
  progressAdd: function(token, id, data, key){ return gasCall('rmProgressAdd', Object.assign({request_id:id}, data||{}, {token:token, client_request_id:key||''})); }
};

/* ==================== RM.api 门面（DEMO 同步包装为 Promise；GAS 走适配层） ==================== */
/* 契约统一：两端均返回 {id,...} / attachments{id,...} / 幂等 duplicate 标记 */

var state = { backend:'DEMO', user:null, token:null, authMode:'', tab:'list', filter:{}, gasError:null,
  cfg:null, rowMap:null, inlineId:null,
  /* NO003-D（P1-05/P0-02）：内存快照 + 并发/迟到响应控制 */
  allRows:null, allStats:null, loadedAt:0, stale:false, loadPromise:null, loadSeq:0,
  renderSeq:0, detailSeq:0, currentDetailId:null, notes:null, notesLoadedAt:0, notesPromise:null, notesSeq:0,
  refreshTimer:null, lastRefreshAt:0, _resetting:false, bucket:'',
  /* NO003-D-FIX2（P0-04）：会话代次 —— 任何身份确立/清除都会 +1，在途响应用它作废 */
  gen:0, formSeq:0, adminSettings:null };

var api = {
  mode: function(){ return state.backend; },
  user: function(){ return state.user; },
  token: function(){ return state.token; },

  list: function(){
    if(state.backend==='GAS') return gasAdapter.list(state.token);
    return Promise.resolve(server.listRequests());
  },
  get: function(id){
    if(state.backend==='GAS') return gasAdapter.get(state.token, id);
    return new Promise(function(resolve, reject){
      try{ resolve(server.getRequest(id)); }catch(e){ reject(e); }
    });
  },
  create: function(data){
    if(state.backend==='GAS') return gasAdapter.create(state.token, data);
    return new Promise(function(resolve, reject){
      try{ resolve(server.createRequest(data)); }catch(e){ reject(e); }
    });
  },
  comment: function(id, body, key){
    if(state.backend==='GAS') return gasAdapter.comment(state.token, id, body, key);
    return new Promise(function(resolve, reject){
      try{ resolve(server.addComment(id, body, key)); }catch(e){ reject(e); }
    });
  },
  attach: function(id, data, key){
    if(state.backend==='GAS') return gasAdapter.attach(state.token, id, data, key);
    return new Promise(function(resolve, reject){
      try{ resolve(server.registerAttachment(id, data, key)); }catch(e){ reject(e); }
    });
  },
  admin: function(id, op, payload, key){
    if(state.backend==='GAS') return gasAdapter.admin(state.token, id, op, payload, key);
    return new Promise(function(resolve, reject){
      try{ resolve(server.adminAction(id, op, payload, key)); }catch(e){ reject(e); }
    });
  },
  attachDelete: function(id, method, key){
    if(state.backend==='GAS') return gasAdapter.attachDelete(state.token, id, method, key);
    return new Promise(function(resolve, reject){
      try{ resolve(server.deleteAttachmentReg(id, method, key)); }catch(e){ reject(e); }
    });
  },
  attachExtend: function(id, days, key){
    if(state.backend==='GAS') return gasAdapter.attachExtend(state.token, id, days, key);
    return new Promise(function(resolve, reject){
      try{ resolve(server.extendRetention(id, days, key)); }catch(e){ reject(e); }
    });
  },
  cleanup: function(){
    if(state.backend==='GAS') return gasAdapter.cleanup(state.token);
    return Promise.resolve(server.cleanupCandidates());
  },
  settings: function(patch, key){
    if(state.backend==='GAS') return gasAdapter.settings(state.token, patch, key);
    return new Promise(function(resolve, reject){
      try{ resolve(server.updateSettings(patch, key)); }catch(e){ reject(e); }
    });
  },
  notes: function(){
    if(state.backend==='GAS') return gasAdapter.notes(state.token);
    return Promise.resolve(server.listNotes());
  },
  publish: function(data, key){
    if(state.backend==='GAS') return gasAdapter.publish(state.token, data, key);
    return new Promise(function(resolve, reject){
      try{ resolve(server.publishNote(data, key)); }catch(e){ reject(e); }
    });
  },
  retryNotify: function(eventIds, key){
    if(state.backend==='GAS') return gasAdapter.retryNotify(state.token, eventIds, key);
    return Promise.resolve({ok:true, retryable:[], requeued:0, attempted:0, note:'DEMO 模式无 Outbox'});
  },
  progressView: function(id){
    if(state.backend==='GAS') return gasAdapter.getProgress(state.token, id);
    return new Promise(function(resolve, reject){
      try{ resolve(server.getProgress(id)); }catch(e){ reject(e); }
    });
  },
  progressAdd: function(id, data, key){
    if(state.backend==='GAS') return gasAdapter.progressAdd(state.token, id, data, key);
    return new Promise(function(resolve, reject){
      try{ resolve(server.addProgress(id, data, key)); }catch(e){ reject(e); }
    });
  },
  /* 登出（§9：INDEPENDENT 服务端吊销；SHARED 提示由门户管理） */
  logout: function(){
    if(state.backend==='GAS'){
      return gasAdapter.logout(state.token).then(function(res){
        try{ localStorage.removeItem('rm_session'); }catch(e){}
        return res || {ok:true};
      });
    }
    server.logoutDemo();
    return Promise.resolve({ok:true, note:'DEMO 会话已退出'});
  }
};

/* ==================== UI ==================== */

function toast(msg, kind){
  var el = document.createElement('div');
  el.className='rm-toast '+(kind||'');
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(function(){ el.remove(); }, 2600);
}
/* NO006-FINAL R2：轻量性能标记（不含凭据/个人数据；供受控实测读取 window.__rmPerf） */
function rmPerf(op, t0, extra){
  try{
    var ms = (t0 && global.performance && performance.now) ? Math.round(performance.now() - t0) : null;
    if(!global.__rmPerf) global.__rmPerf = [];
    var rec = { op: op, ms: ms, at: new Date().toISOString() };
    if(extra) Object.keys(extra).forEach(function(k){ rec[k] = extra[k]; });
    global.__rmPerf.push(rec);
    if(global.console && console.info) console.info('[RM perf]', rec.op, rec.ms + 'ms');
    return rec;
  }catch(e){ return null; }
}
function closeModal(id){
  var el=document.getElementById(id); if(el) el.hidden=true;
  if(id === 'rmStatusOverlay' && statusModalCtx){
    var ctx = statusModalCtx; statusModalCtx = null;
    var rr = getRowById(ctx.id);
    if(rr) paintRowStatusCell(ctx.id, rr);
    var okb = document.getElementById('rmStatusOk'); if(okb) okb.disabled = false;
  }
}
function openModal(id){ var el=document.getElementById(id); if(el) el.hidden=false; }

/* GAS 模式错误横幅（P0-01：网络/鉴权失败 → 停止真实读写，明确提示，不回落 DEMO） */
function setGasError(msg){
  state.gasError = msg;
  var banner = document.getElementById('rmGasErrorBanner');
  if(!banner) return;
  if(msg){
    banner.hidden = false;
    document.getElementById('rmGasErrorText').textContent = msg;
    var btn = document.getElementById('rmNewRequestBtn');
    if(btn) btn.disabled = true;
  }else{
    banner.hidden = true;
    var btn2 = document.getElementById('rmNewRequestBtn');
    if(btn2) btn2.disabled = false;
  }
}
function apiErr(e){
  /* NO003-D-FIX2：会话代次失效 / 来源变化 → 静默（已由 hardReset 统一提示，不再叠加 toast） */
  if(e && (e.code==='SESSION_STALE' || e.code==='SESSION_CHANGED')) return 'SESSION';
  if(e && (e.code==='NETWORK' || String(e.code||'').indexOf('HTTP_')===0 || e.code==='BAD_RESPONSE')) return 'NETWORK';
  if(e && (e.code==='UNAUTHORIZED' || e.code==='AUTH_NOT_CONFIGURED')) return 'AUTH';
  return 'BUSINESS';
}
/* 业务拒绝分层提示（P0-05）：鉴权失效 → 登录面板；配置错误 → 停服横幅；其余 toast */
function rejectMsg(err, prefix){
  var e = String(err||'操作失败');
  if(e==='UNAUTHORIZED'){ showLoginPanel('会话已失效，请重新登录'); return; }
  if(e==='AUTH_NOT_CONFIGURED' || e==='SECRET_INVALID'){ setGasError('服务端鉴权未配置或密钥无效（fail-closed）：'+e); return; }
  if(e==='AUTH_UNAVAILABLE'){ setGasError('认证服务暂不可用（fail-closed）：未授权任何业务数据访问，请稍后重试。'); return; }
  toast((prefix||'操作')+'被拒绝：'+e,'err');
}

/* GAS 业务层错误统一处理（P0-05）：鉴权失效 → 登录面板；配置错误 → 停服横幅；其余 → 横幅 */
function handleResError(err){
  var e = String(err||'');
  if(e==='UNAUTHORIZED'){ onAuthFailure('会话已失效，请重新登录'); return; }
  if(e==='AUTH_NOT_CONFIGURED' || e==='SECRET_INVALID'){ setGasError('服务端鉴权未配置或密钥无效（fail-closed）：'+e); return; }
  if(e==='AUTH_UNAVAILABLE'){ setGasError('认证服务暂不可用（fail-closed）：未授权任何业务数据访问，请稍后重试。'); return; }
  setGasError('GAS 返回错误：'+e);
}

/* 列表分类标识（与服务端 bucketOf_ 同口径；DEMO 行无 bucket 时本地推导） */
function bucketOfRow(r){
  if(r && r.bucket) return r.bucket;
  if(!r) return 'active';
  if(!r.status){
    var ps = publicStatusOf(r);
    return (ps === '完了' || ps === '非採用') ? 'closed' : 'active';
  }
  if(OPEN_STATUSES.indexOf(r.status) < 0) return 'closed';
  return (r.status === 'RELEASED') ? 'released' : 'active';
}

/* ----- P1-01 统计（不随筛选变化：服务端授权范围内 stats 优先） -----
   NO003-D（P1-06）：口径与服务端 computeStatsAllFrom_ 完全一致（含 NEED_INFO / RELEASED），
   避免「卡片数字」与「列表条数」两套算法。 */
function computeStats(allRows){
  /* DEMO 等价实现：与 GAS computeStatsFromDto_ 同口径（bucket + 本人/管理员才有的 status） */
  var month = jstCurrentMonth();
  var c = { total:0, active:0, released:0, closed:0, openAll:0, mine:0,
    PENDING:0, NEED_INFO:0, ACCEPTED:0, DEVELOPING:0, VERIFYING:0, RELEASED:0, ONHOLD:0,
    done:0, rejected:0, doneMonth:0 };
  (allRows||[]).forEach(function(r){
    c.total++;
    var b = bucketOfRow(r);
    if(b === 'active') c.active++; else if(b === 'released') c.released++; else c.closed++;
    if(r.status){
      if(c[r.status] != null) c[r.status]++;
      if(r.status === 'DONE'){ c.done++; if(jstMonthOf(r.completed_at) === month) c.doneMonth++; }
      if(r.status === 'REJECTED') c.rejected++;
    }
  });
  c.openAll = c.active + c.released;
  return c;
}
function renderStats(allRows, serverStats){
  var c = serverStats || computeStats(allRows||[]);
  var ids = ['stat-open','stat-pending','stat-info','stat-accepted','stat-developing','stat-verifying','stat-released','stat-done'];
  var vals = [c.openAll, c.PENDING, c.NEED_INFO, c.ACCEPTED, c.DEVELOPING, c.VERIFYING, c.released, c.doneMonth];
  ids.forEach(function(id, i){
    var el = document.getElementById(id);
    if(!el) return;
    var v = (vals[i] == null ? 0 : vals[i]);
    el.querySelector('.rm-stat-num').textContent = String(v);
    el.classList.toggle('is-zero', v === 0);
  });
  syncStatActive();
}
/* 卡片点击 = 按状态筛选（再点一次取消）；选中态与筛选框联动 */
function syncStatActive(){
  var cur = (state.filter && state.filter.status) || '';
  var bk = state.bucket || '';
  Array.prototype.forEach.call(document.querySelectorAll('.rm-stat'), function(el){
    var st = el.getAttribute('data-stat') || '';
    var bb = el.getAttribute('data-bucket') || '';
    var on;
    if(bb){ on = (bk === bb && !cur && !state.monthDone); }
    else { on = (st === cur && cur !== ''); if(st === 'DONE' && state.monthDone) on = true; }
    el.classList.toggle('is-active', on);
  });
}
function bindStatClicks(){
  Array.prototype.forEach.call(document.querySelectorAll('.rm-stat'), function(el){
    if(el.getAttribute('data-bound')) return;
    el.setAttribute('data-bound', '1');
    el.addEventListener('click', function(){
      if(state.tab !== 'list' && state.tab !== 'mine') switchTab('list');
      var st = el.getAttribute('data-stat') || '';
      var bb = el.getAttribute('data-bucket') || '';
      var sel = document.getElementById('fStatus');
      var cur = sel.value;
      if(bb){
        /* bucket 卡：再点一次取消；同时清掉状态筛选与「本月完了」 */
        state.bucket = (state.bucket === bb) ? '' : bb;
        state.monthDone = false;
        sel.value = '';
      } else if(st === 'DONE'){
        /* 本月完了：只显示「本月实际完成」的记录 */
        state.bucket = '';
        if(state.monthDone && cur === 'DONE'){ state.monthDone = false; sel.value = ''; }
        else { state.monthDone = true; sel.value = 'DONE'; }
      } else {
        state.bucket = '';
        state.monthDone = false;
        sel.value = (cur === st) ? '' : st;
      }
      readFilter();
    });
  });
}

/* ----- 行判定（业务行 vs 公开行） ----- */
function rowIsOpen(r){
  if(r.status) return OPEN_STATUSES.indexOf(r.status)>=0;
  return ['受付','対応中'].indexOf(publicStatusOf(r))>=0;
}
/* v6：一览默认隐藏的行（完了 / 不受理）。他人公开行没有 status，按其公开状态判断。 */
function isHiddenRow(r){
  if(r.status) return LIST_HIDDEN_STATUSES.indexOf(r.status) >= 0;
  /* 他人公开行：完了 / 非採用 均视为「已结束」，默认不进一览（6.6 普通用户非採用未隐藏） */
  return ['完了','非採用'].indexOf(publicStatusOf(r)) >= 0;
}
function rowStatusLabel(r){ return r.status ? (STATUS[r.status]||r.status) : publicStatusOf(r); }
function rowStatusClass(r){ return r.status ? ('st-'+r.status) : publicStatusClass(publicStatusOf(r)); }
function rowTitle(r){ return r.status ? r.title : (r.public_summary || '（申請概要未公開）'); }
function statusMatch(r, want){
  if(!want) return true;
  /* 无内部状态 = 他人公开行 → 不参与状态筛选（否则卡片数与列表条数会分裂） */
  if(!r.status) return false;
  return r.status === want;
}

/* ----- 排序：默认未完了优先；表头可切换 申请日 / 希望完成日 / 状态 ----- */
function sortRowsBy(rows){
  var st = state.sort || { field:'default', dir:'desc' };
  if(st.field === 'default') return sortRows(rows);
  var keyOf = function(r){
    if(st.field === 'created') return String(r.created_at || '');
    if(st.field === 'due') return String(fmtYmd(r.due_date) || '');
    if(st.field === 'status') return String(r.status || publicStatusOf(r) || '');
    return '';
  };
  var mul = (st.dir === 'asc') ? 1 : -1;
  return rows.slice().sort(function(a, b){
    var x = keyOf(a), y = keyOf(b);
    if(!x && !y) return 0;
    if(!x) return 1;                                  /* 空值恒排末尾 */
    if(!y) return -1;
    return x.localeCompare(y) * mul;
  });
}
function sortTh(label, field){
  var st = state.sort || {};
  var active = field && st.field === field;
  var arrow = active ? (st.dir === 'asc' ? ' ▲' : ' ▼') : '';
  return '<th class="rm-th' + (active ? ' is-sorted' : '') + '"' +
    (field ? ' data-sort="' + field + '"' : '') + '>' + label + arrow + '</th>';
}
function bindSortHeaders(wrap){
  Array.prototype.forEach.call(wrap.querySelectorAll('th[data-sort]'), function(th){
    th.addEventListener('click', function(){
      var f = th.getAttribute('data-sort');
      var st = state.sort || { field:'default', dir:'desc' };
      if(st.field !== f){ state.sort = { field:f, dir:'desc' }; }
      else if(st.dir === 'desc'){ state.sort = { field:f, dir:'asc' }; }
      else { state.sort = { field:'default', dir:'desc' }; }   /* 第三次点击回到默认 */
      renderCurrent();
    });
  });
}
/* ----- P1-01 排序：未完了优先，完了历史靠后 ----- */
function sortRows(rows){
  var open = rows.filter(rowIsOpen)
    .sort(function(a,b){ return String(b.created_at).localeCompare(String(a.created_at)) || (a.id<b.id?1:-1); });
  var closed = rows.filter(function(r){ return !rowIsOpen(r); })
    .sort(function(a,b){
      var ka = String(b.completed_at||b.rejected_at||b.updated_at), kb = String(a.completed_at||a.rejected_at||a.updated_at);
      return ka.localeCompare(kb);
    });
  return open.concat(closed);
}

/* ----- 共用：列表/已完成 共用表格 ----- */
function jstTodayYmd(){ return fmtYmd(new Date()); }
function ymdDiff(fromYmd, toYmd){
  if(!fromYmd || !toYmd) return null;
  var a = Date.parse(fromYmd + 'T00:00:00Z'), b = Date.parse(toYmd + 'T00:00:00Z');
  if(isNaN(a) || isNaN(b)) return null;
  return Math.round((b - a) / 86400000);
}
function dueCellHtml(r){
  var d = fmtYmd(r.due_date);
  if(!d) return '<span class="rm-due is-none">—</span>';
  var diff = ymdDiff(jstTodayYmd(), d);
  if(diff === null) return '<span class="rm-due">' + escapeHtml(d) + '</span>';
  if(diff < 0) return '<span class="rm-due is-overdue">' + escapeHtml(d) + '<em>逾期 ' + (-diff) + ' 天</em></span>';
  if(diff <= 3) return '<span class="rm-due is-soon">' + escapeHtml(d) + '<em>剩 ' + diff + ' 天</em></span>';
  return '<span class="rm-due">' + escapeHtml(d) + '</span>';
}
function typeTagHtml(t){ return '<span class="rm-type-tag">' + escapeHtml(t || '—') + '</span>'; }
function toolTextHtml(t){ return '<span class="rm-tool-text">' + escapeHtml(t || '—') + '</span>'; }
function titleCellHtml(r, mine){
  var t = rowTitle(r);
  var urgent = (r.urgency && r.urgency !== '通常') ? '<span class="rm-urg">' + escapeHtml(r.urgency) + '</span>' : '';
  return '<div class="rm-title-main" title="' + escapeHtml(t) + '">' + escapeHtml(t) + urgent + '</div>'
    + '<div class="rm-title-sub"><span class="rm-id-mini">' + escapeHtml(r.id) + '</span>'
    + (mine ? '<span class="rm-mine" title="我提交的">我提交的</span>' : '') + '</div>';
}
function setTabBadge(id, n){
  var el = document.getElementById(id);
  if(!el) return;
  el.textContent = String(n);
  el.hidden = !(n > 0);
}
/* NO006-FINAL R2：管理员列表内状态下拉（仅显示当前状态与合法下一状态；服务端仍做最终校验） */
function canInlineStatus(r){ return !!(state.user && state.user.is_admin && r && r.status); }
function statusCellInnerHtml(r){
  var pri = (r.priority && r.priority !== 'normal')
    ? '<span class="rm-pri pri-' + escapeHtml(r.priority) + '">' + escapeHtml(PRIORITIES[r.priority]) + '</span>' : '';
  if(!canInlineStatus(r)){
    return '<span class="rm-status ' + rowStatusClass(r) + '">' + escapeHtml(rowStatusLabel(r)) + '</span>' + pri;
  }
  var nexts = ALLOWED_TRANSITIONS[r.status] || [];
  var html = '<select class="rm-status-select rm-status ' + rowStatusClass(r) + '" data-role="row-status" aria-label="状态更新（' + escapeHtml(r.id) + '）">'
    + '<option value="" selected disabled>' + escapeHtml(STATUS[r.status] || r.status) + '</option>';
  nexts.forEach(function(t){
    html += '<option value="' + escapeHtml(t) + '">→ ' + escapeHtml(STATUS[t] || t) + '</option>';
  });
  html += '</select><span class="rm-row-save" data-role="row-save" hidden>保存中…</span>';
  return html + pri;
}
function buildTable(rows, opts){
  opts = opts || {};
  var dateOf = opts.dateOf || function(r){ return r.created_at; };
  var html = '<div class="rm-table-wrap"><table class="rm-table">'
    + '<caption class="rm-table-cap">' + escapeHtml(opts.caption || '默认排序：未完了优先；表头可切换排序') + '</caption>'
    + '<thead><tr>'
    + sortTh(opts.firstLabel || '申请日', 'created')
    + sortTh('状态', 'status')
    + '<th class="rm-th rm-th-title">标题 / 编号</th>'
    + '<th class="rm-th rm-th-dept">课室</th>'
    + '<th class="rm-th rm-th-applicant">申请人</th>'
    + '<th class="rm-th rm-th-tool">工具</th>'
    + '<th class="rm-th rm-th-type">类型</th>'
    + sortTh('希望完成日', 'due')
    + '<th class="rm-th rm-th-open" aria-label="展开详情"></th>'
    + '</tr></thead><tbody>';
  rows.forEach(function(r, idx){
    var mine = isOwnRequest(r);
    var closed = !rowIsOpen(r);
    html += '<tr class="rm-card' + (closed ? ' is-closed' : '') + (idx % 2 ? ' rm-odd' : '')
      + '" data-id="' + escapeHtml(r.id) + '" tabindex="0" role="button">';
    html += '<td class="rm-td-num">' + escapeHtml(fmtYmd(dateOf(r))) + '</td>';
    html += '<td class="rm-td-status">' + statusCellInnerHtml(r) + '</td>';
    html += '<td class="rm-td-title">' + titleCellHtml(r, mine) + '</td>';
    html += '<td class="rm-td-dept"><span class="rm-dept-tag">' + escapeHtml(r.dept) + '</span></td>';
    html += '<td class="rm-td-applicant">' + escapeHtml(r.applicant_name || '—') + '</td>';
    html += '<td class="rm-td-tool">' + toolTextHtml(r.tool) + '</td>';
    html += '<td class="rm-td-type">' + typeTagHtml(r.type) + '</td>';
    html += '<td class="rm-td-due">' + dueCellHtml(r) + '</td>';
    html += '<td class="rm-td-open" aria-hidden="true">›</td>';
    html += '</tr>';
  });
  return html + '</tbody></table></div>';
}
function bindRowStatusSelect(sel){
  if(!sel || sel.getAttribute('data-bound')) return;
  sel.setAttribute('data-bound','1');
  sel.addEventListener('mousedown', function(ev){ ev.stopPropagation(); });
  sel.addEventListener('click', function(ev){ ev.stopPropagation(); });
  sel.addEventListener('keydown', function(ev){ if(ev.key==='Enter' || ev.key===' ') ev.stopPropagation(); });
  sel.addEventListener('change', function(){ onRowStatusChange(sel); });
}
function bindRowClicks(wrap){
  Array.prototype.forEach.call(wrap.querySelectorAll('tr.rm-card'), function(el){
    el.addEventListener('click', function(ev){
      if(ev.target && ev.target.closest && ev.target.closest('select,button,a,input,textarea,label')) return;
      toggleInlineDetail(el);
    });
    el.addEventListener('keydown', function(ev){
      if(ev.key === 'Enter' && !(ev.target && ev.target.closest && ev.target.closest('select,button,a,input,textarea,label'))){
        ev.preventDefault(); toggleInlineDetail(el);
      }
    });
    var sel = el.querySelector('select[data-role="row-status"]');
    if(sel) bindRowStatusSelect(sel);
  });
}
/* v6（用户要求「一行固定」）：让表格容器自己滚动，thead 才能 sticky。
   高度 = 视口高度 − 表格顶部位置，保证滚动时表头（含「标题 / 编号」列名）始终可见。 */
function syncTableHeight(){
  var wrap = document.querySelector('#rmListView .rm-table-wrap');
  if(!wrap) return;
  var top = wrap.getBoundingClientRect().top;
  var avail = window.innerHeight - Math.max(top, 0) - 14;
  var h = Math.max(240, Math.min(avail, window.innerHeight - 120));
  wrap.style.maxHeight = Math.round(h) + 'px';
}
if(typeof window !== 'undefined' && window.addEventListener){
  window.addEventListener('resize', function(){ syncTableHeight(); });
}
function hasAnyFilter(){
  var f = state.filter || {};
  return !!(f.dept || f.tool || f.type || f.status || f.keyword || f.includeClosed);
}
function syncResetState(){
  var b = document.getElementById('fReset');
  if(b) b.disabled = !hasAnyFilter();
  syncStatActive();
}

/* ----- 数据快照（NO003-D P1-05）：页签 / 筛选 / 排序一律本地处理，不再逐次请求 GAS ----- */
function rowsAll(){ return state.allRows || []; }
function loadAll(force){
  if(!force && state.allRows) return Promise.resolve({ ok:true, rows:state.allRows, stats:state.allStats, cached:true });
  if(state.loadPromise) return state.loadPromise;        /* 并发刷新合并为一次请求 */
  var seq = ++state.loadSeq;                             /* 写入成功后的 invalidate 会作废本次响应 */
  var gen = state.gen;                                   /* 身份代次 */
  var p;
  if(state.backend === 'GAS'){
    sessionLoadStartedAt = Date.now();
    p = gasAdapter.init(state.token);                    /* 一次往返：user + config + rows + stats */
  } else {
    var r0 = server.listRequests();
    p = Promise.resolve({ ok:true, rows:r0.rows||[], stats:computeStats(r0.rows||[]) });
  }
  /* NO003-D-FIX2（P1-06-3）：旧请求结束时**不得**清掉新请求的 loadPromise
     （否则新请求会被后续 invalidate/refresh 当成已完成，导致读到旧数据）。 */
  var self = null;
  function settle(){
    if(state.loadPromise === self) state.loadPromise = null;
  }
  self = p.then(function(res){
    settle();
    if(gen !== state.gen){                               /* 身份已变 → 丢弃 */
      return { ok:true, rows:state.allRows||[], stats:state.allStats, cached:true, discarded:true };
    }
    if(seq !== state.loadSeq){                           /* 已失效（写入后刷新）→ 丢弃 */
      return { ok:true, rows:state.allRows||[], stats:state.allStats, cached:true, discarded:true };
    }
    if(res && res.ok === false && res.error){
      throw { code: String(res.error), msg: String(res.error) };   /* 业务/配置错误必须显式抛出 */
    }
    if(res && res.ok !== false && !res.error){
      if(res.user){
        sessionProofAt = Date.now();
        var wasAdmin = !!(state.user && state.user.is_admin);
        state.user = res.user;
        setAdminVisibility(!!res.user.is_admin);         /* 双向更新（撤销权限时也会隐藏） */
        if(wasAdmin && !res.user.is_admin){ revokeAdminSurfaces('管理员权限已被取消'); }
        else if(wasAdmin !== !!res.user.is_admin && state.tab === 'admin'){ state.tab = 'list'; }
      }
      // A downgrade first clears the previous admin snapshot. These rows belong to the new role.
      state.allRows = res.rows || [];
      state.allStats = res.stats || null;
      state.loadedAt = Date.now();
      state.stale = false;
      var mt = document.getElementById('rmModeText');
      if(mt && state.backend === 'GAS') mt.textContent = '已连接';
      if(res.config) state.cfg = res.config;
    }
    return res;
  }, function(e){ settle(); throw e; });
  state.loadPromise = self;
  return self;
}
function invalidateAll(){
  /* NO003-D-FIX1（P1-06-1）：写入成功后必须取得「写入之后」的数据 —— 作废所有在途请求 */
  state.loadSeq++;
  state.loadPromise = null;
  state.allRows = null; state.allStats = null; state.loadedAt = 0;
}

function renderCurrent(){
  if(state.tab==='list' || state.tab==='mine') return renderList();
  if(state.tab==='history') return renderHistory();
  if(state.tab==='notes') return renderNotes();
  if(state.tab==='admin') return renderAdmin();
}
/* 列表重渲染后校对 inlineId / currentDetailId 与实际 DOM（NO003-D P0-02） */
function syncInlineState(){
  var el = document.getElementById('rmInlineRow');
  if(!el || !state.rowMap || !state.rowMap[state.inlineId]){
    state.inlineId = null;
    state.currentDetailId = null;
  }
}
function isOwnRequest(r){
  return !!(state.user && state.user.email && r.applicant_email &&
    String(r.applicant_email).trim().toLowerCase() === String(state.user.email).trim().toLowerCase());
}
function setBadges(allRows){
  var unfinished = allRows.filter(function(r){ return !isHiddenRow(r); });
  setTabBadge('tabBadgeList', unfinished.length);
  setTabBadge('tabBadgeMine', allRows.filter(function(r){ return isOwnRequest(r) && !isHiddenRow(r); }).length);
  setTabBadge('tabBadgeHistory', allRows.filter(isHistoryRow).length);
}

/* 当前页签 + 筛选条件下的可见行（本地派生；与 renderList 共用，供局部更新后重算） */
function computeVisibleRows(allRows){
  var f = state.filter || {};
  var showClosed = (state.tab === 'mine') || !!(f.includeClosed || f.status || state.bucket);
  var monthOnly = !!state.monthDone;
  var month = jstCurrentMonth();
  var bk = state.bucket || '';
  var rows = allRows || [];
  if(state.tab === 'mine') rows = rows.filter(isOwnRequest);
  rows = rows.filter(function(r){
    if(bk === 'open'){ if(bucketOfRow(r) === 'closed') return false; }
    else if(bk && bucketOfRow(r) !== bk) return false;
    if(!showClosed && isHiddenRow(r)) return false;
    if(monthOnly && !(r.status === 'DONE' && jstMonthOf(r.completed_at) === month)) return false;
    return (!f.dept || r.dept === f.dept) && (!f.tool || r.tool === f.tool)
      && (!f.type || r.type === f.type) && statusMatch(r, f.status)
      && (!f.keyword || [r.id, r.title || '', r.public_summary || '', r.applicant_name || '', r.tool, r.dept, r.type]
          .join('\n').toLowerCase().indexOf(f.keyword.toLowerCase()) >= 0);
  });
  return sortRowsBy(rows);
}

/* ----- 需求一览 / 我的申请（同一份快照 + 本地筛选） ----- */
function renderList(){
  var seq = ++state.renderSeq;
  var keepInline = state.inlineId;              /* 重渲染前记录正在看的详情 */
  return loadAll().then(function(res){
    if(seq !== state.renderSeq) return;                  /* 迟到响应：丢弃，不得覆盖新页签 */
    if(!res || res.ok === false){ handleResError((res && res.error) || ''); return; }
    /* 仅「真实网络往返成功」才解除 STOP；本地缓存重渲染不得清除旧数据/断网警告 */
    if(res.cached !== true) setGasError(null);
    var allRows = rowsAll();
    renderStats(allRows, state.allStats);
    setBadges(allRows);

    var f = state.filter;
    /* 我的申请：默认显示本人全部申请历史（P1-06-3）；需求一览：默认只显示尚需推进 */
    var showClosed = (state.tab === 'mine') || !!(f.includeClosed || f.status || state.bucket);
    var rows = computeVisibleRows(allRows);
    state.rowMap = {};
    rows.forEach(function(r){ state.rowMap[r.id] = r; });

    var cnt = document.getElementById('fCount');
    if(cnt) cnt.textContent = '共 ' + rows.length + ' 件';
    syncResetState();

    var wrap = document.getElementById('rmListView');
    var empty = document.getElementById('rmEmpty');
    if(!rows.length){
      wrap.innerHTML = '';
      empty.hidden = false;
      setEmptyText(showClosed, hasAnyFilter());
      syncInlineState();
      return;
    }
    empty.hidden = true;
    wrap.innerHTML = buildTable(rows, {
      firstLabel:'申请日',
      caption: showClosed
        ? (state.tab==='mine' ? '我的全部申请（含已完了 / 不受理 / 正式上线）；表头可切换排序' : '含已完了 / 不受理；表头可切换排序')
        : '默认只显示尚需推进的需求（已完了 / 不受理默认隐藏；正式上线可点「上线待归档」查看）；表头可切换排序'
    });
    bindRowClicks(wrap);
    bindSortHeaders(wrap);
    syncTableHeight();
    /* NO003-D-FIX1（P0-03）：列表重渲染会移除行内详情 DOM —— 若该详情仍应可见则自动重开 */
    if(keepInline && state.rowMap && state.rowMap[keepInline]) reopenDetail(keepInline);
    else syncInlineState();
  }).catch(function(e){
    handleApiErr(e);
  });
}


/* ==================== NO006-FINAL R2：列表内状态更新（管理者） ====================
   - 只在管理员可见的下拉中显示「当前状态 + 合法下一状态」；
   - 复用后端 rmAdmin(transition) 状态机、权限与理由规则（非受理迁移必须填写理由）；
   - 乐观并发：携带 expected_status；服务端返回 STATE_CONFLICT:<実際の状態>；
   - 成功：仅局部更新该行 + 统计 + 徽标（不整页刷新、不重新加载详情）；
   - 失败：保持原状态并提示；通信异常时先核对实际状态再允许重试（同一幂等键）。 */
var rowStatusState = {};
var statusModalCtx = null;
function getRowById(id){
  var arr = state.allRows || [];
  for(var i = 0; i < arr.length; i++){ if(arr[i].id === id) return arr[i]; }
  return null;
}
function updateStateRow(newRow){
  if(!newRow || !state.allRows) return;
  var arr = state.allRows, found = false;
  for(var i = 0; i < arr.length; i++){ if(arr[i].id === newRow.id){ arr[i] = newRow; found = true; break; } }
  if(!found) arr.push(newRow);
  state.allStats = computeStats(arr);
  state.loadedAt = Date.now();
}
function findRowEl(id){
  var list = document.querySelectorAll('#rmListView tbody tr.rm-card');
  for(var i = 0; i < list.length; i++){ if(list[i].getAttribute('data-id') === id) return list[i]; }
  return null;
}
function paintRowStatusCell(id, r){
  var tr = findRowEl(id); if(!tr || !r) return;
  var td = tr.querySelector('.rm-td-status'); if(!td) return;
  td.innerHTML = statusCellInnerHtml(r);
  var sel = td.querySelector('select[data-role="row-status"]');
  if(sel) bindRowStatusSelect(sel);
}
function setRowSavingUI(id, saving, text){
  var tr = findRowEl(id); if(!tr) return;
  var sel = tr.querySelector('select[data-role="row-status"]');
  if(sel) sel.disabled = !!saving;
  var sp = tr.querySelector('[data-role="row-save"]');
  if(sp){
    if(saving){ sp.hidden = false; sp.textContent = text || '保存中…'; }
    else if(!text){ sp.hidden = true; sp.textContent = ''; }
    else { sp.hidden = false; sp.textContent = text; }
  }
  tr.classList.toggle('is-row-saving', !!saving);
}
function setStatusModalMsg(msg){
  var el = document.getElementById('rmStatusMsg');
  if(el){ el.textContent = msg || ''; el.className = 'rm-status-msg' + (msg ? ' is-err' : ''); }
}
function closeStatusModalAfterSuccess(){
  statusModalCtx = null;
  closeModal('rmStatusOverlay');
}
function onRowStatusChange(sel){
  var tr = sel && sel.closest ? sel.closest('tr.rm-card') : null;
  if(!tr) return;
  var id = tr.getAttribute('data-id');
  var r = getRowById(id);
  var to = sel.value;
  if(!r || !to) return;
  if(rowStatusState[id] && rowStatusState[id].saving){ return; }
  if((ALLOWED_TRANSITIONS[r.status] || []).indexOf(to) < 0){
    toast('この状態には直接変更できません：' + (STATUS[r.status] || r.status) + ' → ' + (STATUS[to] || to), 'err');
    paintRowStatusCell(id, r);
    return;
  }
  if(to === 'ACCEPTED'){
    doRowStatusUpdate(id, r, to, '', false);
    return;
  }
  statusModalCtx = { id: id, to: to };
  var txt = document.getElementById('rmStatusText');
  if(txt) txt.textContent = '「' + (r.title || r.id) + '」：' + (STATUS[r.status] || r.status) + ' → ' + (STATUS[to] || to);
  var reasonEl = document.getElementById('rmStatusReason'); if(reasonEl) reasonEl.value = '';
  setStatusModalMsg('');
  var okBtn = document.getElementById('rmStatusOk'); if(okBtn) okBtn.disabled = false;
  openModal('rmStatusOverlay');
  if(reasonEl) setTimeout(function(){ try{ reasonEl.focus(); }catch(e){} }, 50);
}
function confirmRowStatusModal(ev){
  ev.preventDefault();
  if(!statusModalCtx) return;
  var reasonEl = document.getElementById('rmStatusReason');
  var reason = reasonEl ? String(reasonEl.value || '').trim() : '';
  if(!reason){ setStatusModalMsg('理由を入力してください（必須）'); if(reasonEl) reasonEl.focus(); return; }
  var ctx = statusModalCtx;
  var r = getRowById(ctx.id);
  if(!r){ closeStatusModalAfterSuccess(); return; }
  var okBtn = document.getElementById('rmStatusOk'); if(okBtn) okBtn.disabled = true;
  setStatusModalMsg('');
  doRowStatusUpdate(ctx.id, r, ctx.to, reason, true);
}
function applyRowAfterStatusChange(id, newRow, fromStatus, toStatus){
  updateStateRow(newRow);
  renderStats(state.allRows, state.allStats || computeStats(state.allRows));
  setBadges(state.allRows);
  var visible = computeVisibleRows(state.allRows || []);
  var stillVisible = false;
  for(var i = 0; i < visible.length; i++){ if(visible[i].id === id){ stillVisible = true; break; } }
  var tr = findRowEl(id);
  if(!stillVisible){
    if(tr && tr.parentNode) tr.parentNode.removeChild(tr);
    if(state.inlineId === id) closeInlineDetail();
  } else if(!tr){
    renderList(); return;   /* 元々非表示だった行が対象になった → ローカル再描画（通信なし） */
  } else {
    paintRowStatusCell(id, newRow);
    if(state.inlineId === id){
      var body = document.getElementById('rmInlineBody');
      var node = body && body.querySelector('.rm-d-head .rm-status');
      if(node){ node.textContent = rowStatusLabel(newRow); node.className = 'rm-status ' + rowStatusClass(newRow); }
    }
  }
  if(state.rowMap) state.rowMap[id] = newRow;
  var cnt = document.getElementById('fCount');
  if(cnt) cnt.textContent = '共 ' + visible.length + ' 件';
}
function doRowStatusUpdate(id, r, to, reason, fromModal){
  if(rowStatusState[id] && rowStatusState[id].saving) return;
  rowStatusState[id] = { saving:true };
  var t0 = (global.performance && performance.now) ? performance.now() : 0;
  setRowSavingUI(id, true);
  if(fromModal){ var ob0 = document.getElementById('rmStatusOk'); if(ob0) ob0.disabled = true; }
  var keyScope = 'rs|' + id + '|' + r.status + '|' + to;
  var key = actionKeyMap[keyScope];
  if(!key){ key = genFormKey(); actionKeyMap[keyScope] = key; }
  var payload = { to: to, reason: reason || '', expected_status: r.status };
  var gen = state.gen;
  function finishSaving(){ delete rowStatusState[id]; setRowSavingUI(id, false); }
  function handleConflict(actual){
    var cur = getRowById(id) || {};
    if(actual){
      var patched = {}; Object.keys(cur).forEach(function(k){ patched[k] = cur[k]; });
      patched.status = actual; updateStateRow(patched);
      applyRowAfterStatusChange(id, patched, cur.status, actual);
    }
    toast('他の操作で状態が「' + (STATUS[actual] || actual || '?') + '」に更新されています。最新の状態を再読み込みしました', 'err');
    rmPerf('row_status_conflict', t0, { actual: actual, from: r.status, to: to });
    function relist(){
      api.list().then(function(lst){
        if(gen !== state.gen) return;
        if(lst && lst.ok && lst.rows){
          var fresh = null;
          for(var i = 0; i < lst.rows.length; i++){ if(lst.rows[i].id === id){ fresh = lst.rows[i]; break; } }
          if(fresh){ updateStateRow(fresh); applyRowAfterStatusChange(id, fresh, fresh.status, fresh.status); }
        }
      }).catch(function(){});
    }
    if(fromModal){ closeStatusModalAfterSuccess(); }
    finishSaving();
    relist();
  }
  api.admin(id, 'transition', payload, key).then(function(res){
    if(gen !== state.gen) return;
    if(res && res.ok){
      delete actionKeyMap[keyScope];
      var newR = res.row || null;
      if(!newR){
        newR = {}; Object.keys(r).forEach(function(k){ newR[k] = r[k]; });
        newR.status = res.status || to;
        if(res.updated_at) newR.updated_at = res.updated_at;
      }
      if(fromModal) closeStatusModalAfterSuccess();
      finishSaving();
      applyRowAfterStatusChange(id, newR, r.status, newR.status);
      toast('状態を更新しました：' + (STATUS[r.status] || r.status) + ' → ' + (STATUS[newR.status] || newR.status) + (res.duplicate ? '（冪等再試行）' : ''), 'ok');
      rmPerf('row_status_change', t0, { from: r.status, to: newR.status, duplicate: !!res.duplicate });
    } else if(res && res.ok === false){
      var err = String(res.error || '操作失敗');
      if(err.indexOf('STATE_CONFLICT:') === 0){
        handleConflict(err.slice('STATE_CONFLICT:'.length));
        return;
      }
      finishSaving();
      if(err === 'UNAUTHORIZED' || err === 'AUTH_NOT_CONFIGURED' || err === 'AUTH_UNAVAILABLE'){
        rejectMsg(err, '状態更新');
        if(fromModal) closeStatusModalAfterSuccess(); else paintRowStatusCell(id, r);
        return;
      }
      var friendly = err === 'REASON_REQUIRED' ? '理由が必要です（REASON_REQUIRED）'
        : (err.indexOf('BAD_STATE:') === 0 ? '現在の状態からは変更できません（' + err + '）' : err);
      if(fromModal){
        setStatusModalMsg('更新に失敗しました：' + friendly + '（行の状態は変更されていません）');
        var ob = document.getElementById('rmStatusOk'); if(ob) ob.disabled = false;
      } else {
        paintRowStatusCell(id, r);
        toast('状態更新に失敗しました：' + friendly + '（元の状態を保持しています）', 'err');
      }
      rmPerf('row_status_error', t0, { error: err.slice(0, 60) });
    }
  }).catch(function(e){
    if(gen !== state.gen) return;
    if(apiErr(e) === 'SESSION') return;
    if(apiErr(e) === 'AUTH'){ finishSaving(); onAuthFailure('会话已失效，请重新登录'); return; }
    /* 通信エラー/タイムアウト：実状態を確認してから再試行を許可（同一キーで二重更新防止） */
    setRowSavingUI(id, true, '確認中…');
    if(fromModal) setStatusModalMsg('通信エラー：実際の状態を確認しています…');
    api.list().then(function(lst){
      if(gen !== state.gen) return;
      finishSaving();
      var cur = null;
      if(lst && lst.ok && lst.rows){
        for(var i = 0; i < lst.rows.length; i++){ if(lst.rows[i].id === id){ cur = lst.rows[i]; break; } }
      }
      if(cur && cur.status === to){
        applyRowAfterStatusChange(id, cur, r.status, to);
        delete actionKeyMap[keyScope];
        if(fromModal) closeStatusModalAfterSuccess();
        toast('通信エラーでしたが、状態は「' + (STATUS[to] || to) + '」へ更新済みと確認しました', 'ok');
        rmPerf('row_status_change', t0, { from: r.status, to: to, reconciled: true });
      } else if(cur){
        updateStateRow(cur); applyRowAfterStatusChange(id, cur, cur.status, cur.status);
        if(fromModal){
          setStatusModalMsg('状態は「' + (STATUS[cur.status] || cur.status) + '」のままです。同じ内容で再試行できます（二重更新は防止されます）。');
          var ob2 = document.getElementById('rmStatusOk'); if(ob2) ob2.disabled = false;
        } else {
          toast('状態は更新されていません（現在：' + (STATUS[cur.status] || cur.status) + '）。再試行できます。', 'err');
        }
      } else {
        if(fromModal){
          setStatusModalMsg('状態を確認できませんでした。再接続後に「更新」で再試行してください（二重更新は防止されます）。');
          var ob3 = document.getElementById('rmStatusOk'); if(ob3) ob3.disabled = false;
        } else {
          paintRowStatusCell(id, r);
          toast('通信エラー：状態を確認できませんでした。再接続後に再試行してください。', 'err');
        }
      }
    }, function(){
      if(gen !== state.gen) return;
      finishSaving();
      if(fromModal){
        setStatusModalMsg('通信エラー：状態を確認できませんでした。再接続後に再試行してください。');
        var ob4 = document.getElementById('rmStatusOk'); if(ob4) ob4.disabled = false;
      } else {
        paintRowStatusCell(id, r);
        toast('通信エラー：状態を確認できませんでした。再接続後に再試行してください。', 'err');
      }
    });
  });
}

/* ----- 历史需求：已完了 + 不受理（完成日 / 拒绝日口径，不用 updated_at 冒充） ----- */
function isHistoryRow(r){
  if(r.status) return HISTORY_STATUSES.indexOf(r.status) >= 0;
  var ps = publicStatusOf(r);
  return ps === '完了' || ps === '非採用';
}
function historyDateOf(r){
  if(r.status === 'DONE') return r.completed_at || '';
  if(r.status === 'REJECTED') return r.rejected_at || '';
  return r.completed_at || r.rejected_at || '';
}
function renderHistory(){
  var seq = ++state.renderSeq;
  var keepInline = state.inlineId;
  return loadAll().then(function(res){
    if(seq !== state.renderSeq) return;
    if(!res || res.ok === false){ handleResError((res && res.error) || ''); return; }
    if(res.cached !== true) setGasError(null);
    var allRows = rowsAll();
    renderStats(allRows, state.allStats);
    setBadges(allRows);

    var rows = allRows.filter(isHistoryRow).slice().sort(function(a, b){
      return String(historyDateOf(b)).localeCompare(String(historyDateOf(a)));
    });
    /* 6.6：历史需求页表头排序（完成日 / 状态 / 希望完成日）—— 默认按完成日倒序 */
    var so = state.sort || {};
    if(so.field && so.field !== 'default'){
      var mul = (so.dir === 'asc') ? 1 : -1;
      rows.sort(function(a, b){
        function key(r){
          if(so.field === 'created') return String(historyDateOf(r));
          if(so.field === 'due') return String(fmtYmd(r.due_date) || '');
          if(so.field === 'status') return String(r.status || publicStatusOf(r) || '');
          return '';
        }
        var x = key(a), y = key(b);
        if(!x && !y) return 0;
        if(!x) return 1;
        if(!y) return -1;
        return x.localeCompare(y) * mul;
      });
    }
    state.rowMap = {};
    rows.forEach(function(r){ state.rowMap[r.id] = r; });

    var wrap = document.getElementById('rmListView');
    var empty = document.getElementById('rmEmpty');
    if(!rows.length){
      wrap.innerHTML = '';
      empty.hidden = false;
      var t0 = document.getElementById('rmEmptyTitle'), x0 = document.getElementById('rmEmptyText');
      if(t0) t0.textContent = '还没有已完成 / 不受理的需求';
      if(x0) x0.textContent = '需求进入「完了」或「不受理」后，会按对应日期倒序出现在这里。';
      syncInlineState();
      return;
    }
    empty.hidden = true;
    wrap.innerHTML = buildTable(rows, {
      firstLabel: '完成日',
      dateOf: function(r){ return historyDateOf(r); },
      caption: '已完了 / 不受理（完成日・拒绝日倒序，非 updated_at）；表头可切换排序'
    });
    bindRowClicks(wrap);
    bindSortHeaders(wrap);
    syncTableHeight();
    if(keepInline && state.rowMap && state.rowMap[keepInline]) reopenDetail(keepInline);
    else syncInlineState();
  }).catch(function(e){ handleApiErr(e); });
}

/* ----- 更新公告（Release_Notes，含从门户迁移的 75 条历史公告） ----- */
/* NO003-D-FIX2（P1-06-2）：公告缓存失效 —— 递增 notesSeq 让所有在途公告响应作废 */
function invalidateNotes(){ state.notes = null; state.notesLoadedAt = 0; state.notesSeq++; }

function renderNotes(){
  var seq = ++state.renderSeq;
  var wrap = document.getElementById('rmListView');
  var empty = document.getElementById('rmEmpty');
  function paint(list){
    if(seq !== state.renderSeq) return;
    if(!list.length){
      wrap.innerHTML = '';
      empty.hidden = false;
      var t0 = document.getElementById('rmEmptyTitle'), x0 = document.getElementById('rmEmptyText');
      if(t0) t0.textContent = '还没有更新公告';
      if(x0) x0.textContent = '管理员发布更新公告后，会按发布日期倒序出现在这里。';
      return;
    }
    empty.hidden = true;
    var h = '<div class="rm-admin-actions" style="margin:8px 0"><button type="button" class="rm-btn rm-btn-sm" id="rmNotesRefresh">刷新公告</button></div>'
      + '<div class="rm-table-wrap"><table class="rm-table rm-notes-table">'
      + '<caption class="rm-table-cap">更新公告（发布日期倒序，共 ' + list.length + ' 条）</caption>'
      + '<thead><tr><th class="rm-th">发布日期</th><th class="rm-th">工具</th><th class="rm-th">类型</th>'
      + '<th class="rm-th">版本</th><th class="rm-th rm-th-title">内容</th><th class="rm-th">发布者</th></tr></thead><tbody>';
    list.forEach(function(n, i){
      h += '<tr class="' + (i % 2 ? 'rm-odd' : '') + '">'
        + '<td class="rm-td-num">' + escapeHtml(fmtYmd(n.published_at)) + '</td>'
        + '<td>' + escapeHtml(n.tool || '—') + '</td>'
        + '<td>' + escapeHtml(UPDATE_TYPES[n.update_type] || n.update_type || '—') + '</td>'
        + '<td>' + escapeHtml(n.version || '—') + '</td>'
        + '<td class="rm-td-title"><div class="rm-title-main" title="' + escapeHtml(n.summary || '') + '">' + escapeHtml(n.summary || '') + '</div></td>'
        + '<td>' + escapeHtml(n.publisher_name || n.publisher || '—') + '</td></tr>';
    });
    h += '</tbody></table></div>';
    wrap.innerHTML = h;
    var rb = document.getElementById('rmNotesRefresh');
    if(rb) rb.addEventListener('click', function(){
      guardButton(rb, function(){
        invalidateNotes();
        return renderNotes().then(function(){ toast('公告已刷新', 'ok'); });
      });
    });
  }
  /* 缓存 5 分钟内复用；超时可手动刷新（公告变化频率低，避免每次切页签都请求） */
  if(state.notes && (Date.now() - state.notesLoadedAt) < 300000){ paint(state.notes); return Promise.resolve(); }

  /* NO003-D-FIX2（P1-06-1）：并发请求期间离开公告页再进入 —— 复用同一 promise，
     但**由本次调用自己重绘**（旧调用的 paint 已因 renderSeq 变化被丢弃，否则会留空白）。 */
  if(state.notesPromise){
    return state.notesPromise.then(function(){
      if(seq !== state.renderSeq) return;
      paint(state.notes || []);
    }, function(){ /* 错误已由发起方处理 */ });
  }

  var reqSeq = ++state.notesSeq;
  var self = api.notes().then(function(res){
    if(state.notesPromise === self) state.notesPromise = null;
    /* 已失效（手动刷新 / 发布 / 身份变化）→ 旧响应不得回填缓存 */
    if(reqSeq !== state.notesSeq) return;
    if(!res || res.ok === false){ handleResError((res && res.error) || ''); return; }
    state.notes = (res.rows || []).slice().sort(function(a, b){ return String(b.published_at||'').localeCompare(String(a.published_at||'')); });
    state.notesLoadedAt = Date.now();
    if(seq === state.renderSeq) paint(state.notes);
  }).catch(function(e){
    if(state.notesPromise === self) state.notesPromise = null;
    if(reqSeq === state.notesSeq) handleApiErr(e);
  });
  state.notesPromise = self;
  return self;
}

/* ----- 管理中心 ----- */
function renderAdmin(){
  /* NO003-D-FIX2（P1-06-8）：正在编辑清理规则 → 不重绘（否则用户输入被冲掉） */
  if(adminSettingsDirty()){ return Promise.resolve({ ok:true, skipped:'editing' }); }
  var seq = ++state.renderSeq;                 /* NO003-D-FIX1：管理中心的迟到响应不得覆盖其他页签 */
  var wrap = document.getElementById('rmListView');
  var empty = document.getElementById('rmEmpty');
  empty.hidden = true;
  return api.cleanup().then(function(cleanup){
    if(seq !== state.renderSeq) return;        /* 已切走页签 / 已被列表渲染覆盖 → 丢弃 */
    if(!cleanup || cleanup.ok===false){ toast('待清理清单获取失败：'+((cleanup&&cleanup.error)||''),'err'); cleanup={rows:[],settings:{},invalid:[]}; }
    var st = cleanup.settings||{};
    state.adminSettings = { retention_done_days: String(st.retention_done_days||30),
      retention_rejected_days: String(st.retention_rejected_days||7) };
    var statsNow = (function(){
      var ids = ['stat-open','stat-pending','stat-accepted','stat-developing','stat-verifying','stat-done'];
      return ids.map(function(id){ var el=document.getElementById(id); return el? el.querySelector('.rm-stat-num').textContent : '?'; }).join(' / ');
    })();
    var html = '';
    html+='<div class="rm-admin-sec"><h3>统计概览（未完了/待受理/等待开发/开发中/现场验证/本月完了）</h3><div class="rm-card-meta">'+statsNow+'</div></div>';
    html+='<div class="rm-admin-sec"><h3>更新公告</h3>'
      +'<div class="rm-admin-actions"><button type="button" class="rm-btn rm-btn-primary" id="rmPublishNoteBtn">＋ 发布更新公告</button></div>'
      +'<p class="rm-card-meta" style="margin-top:10px">需求「正式上线」时可在状态变更中选择同时发布公告；历史门户公告已迁移，在「更新公告」页签查看。</p></div>';
    html+='<div class="rm-admin-sec"><h3>附件清理管理（BOX_LINK_MODE · 待清理清单）</h3>';
    if(!cleanup.rows || !cleanup.rows.length){
      html+='<p class="rm-card-meta">当前无待清理附件（完了 '+escapeHtml(String(st.retention_done_days||30))+' 天 / 不受理 '+escapeHtml(String(st.retention_rejected_days||7))+' 天后进入清单；特殊保留除外；按 completed_at/rejected_at 计算）。</p>';
    } else {
      html+='<p class="rm-card-meta">待清理 '+cleanup.rows.length+' 件（按 completed_at/rejected_at 口径）。管理员可打开对应 Box 文件夹核实后登记手动清理结果；也可延长保留期限。删除附件不删除需求本体与审计历史。</p>';
      html+='<table class="rm-attach-table"><tr><th>需求</th><th>Box 链接</th><th>原文件名</th><th>状态</th><th>操作</th></tr>';
      cleanup.rows.forEach(function(item){
        var a = item.attachment;
        html+='<tr><td>'+escapeHtml(a.request_id)+'<br><span style="color:#64748b">'+escapeHtml(item.reason)+'</span></td>';
        html+='<td><a href="'+escapeHtml(a.url)+'" target="_blank" rel="noopener noreferrer">'+escapeHtml(a.url)+'</a></td>';
        html+='<td>'+escapeHtml(a.original_name||'—')+'</td>';
        html+='<td><span class="rm-a-status-'+a.status+'">'+(a.status==='admin_deleted'?'管理员登记已删除':'已登记链接／待确认')+'</span></td>';
        html+='<td><button type="button" class="rm-btn rm-btn-sm" data-extend="'+escapeHtml(a.id)+'">延长保留30天</button> '
          +'<button type="button" class="rm-btn rm-btn-sm rm-btn-danger" data-cleanup="'+escapeHtml(a.id)+'">登记手动清理</button></td></tr>';
      });
      html+='</table>';
    }
    if(cleanup.invalid && cleanup.invalid.length){
      html+='<p class="rm-card-meta" style="color:#b45309">检出无效清理条目（未知状态/无效日期）'+cleanup.invalid.length+' 件：'+escapeHtml(cleanup.invalid.map(function(x){return x.attachment_id+':'+x.reason;}).join(' / '))+'</p>';
    }
    html+='</div>';
    html+='<div class="rm-admin-sec"><h3>清理规则设定</h3><div class="rm-admin-actions">'
      +'<label style="font-size:13px">完了保留天数 <input type="number" id="rmRetDone" min="1" max="365" value="'+escapeHtml(String(st.retention_done_days||30))+'" class="rm-input" style="width:70px"></label>'
      +'<label style="font-size:13px">不受理保留天数 <input type="number" id="rmRetRej" min="1" max="365" value="'+escapeHtml(String(st.retention_rejected_days||7))+'" class="rm-input" style="width:70px"></label>'
      +'<button type="button" class="rm-btn" id="rmSaveSettings">保存设定</button></div></div>';
    if(state.backend==='GAS'){
      html+='<div class="rm-admin-sec"><h3>Teams 通知</h3><div class="rm-admin-actions">'
        +'<button type="button" class="rm-btn" id="rmRetryNotifyBtn">查看可重试通知事件</button></div>'
        +'<p class="rm-card-meta" style="margin-top:8px">通知持久化于 Outbox 表：pending→sending→sent/failed/uncertain，失败 3 次终止待人工；发送内容仅需求编号/类型/门户入口。人工重试按事件逐条执行（不无条件批量重发）。</p>'
        +'<div id="rmRetryList"></div></div>';
    } else {
      html+='<div class="rm-admin-sec"><h3>DEMO 数据</h3><div class="rm-admin-actions">'
        +'<button type="button" class="rm-btn rm-btn-danger" id="rmResetDemo">重置 DEMO 数据（重新种子）</button></div>'
        +'<p class="rm-card-meta" style="margin-top:8px">仅影响本机 localStorage 模拟数据，不涉及任何真实 GAS / Sheet / Box / Teams。</p></div>';
    }
    if(seq !== state.renderSeq) return;
    wrap.innerHTML=html;

    var pub = document.getElementById('rmPublishNoteBtn');
    if(pub) pub.addEventListener('click', function(){ openNoteModal(); });
    var rst = document.getElementById('rmResetDemo');
    if(rst) rst.addEventListener('click', function(){
      if(confirm('重置 DEMO 模拟数据？')){ server.resetDemo(); location.reload(); }
    });
    var rn = document.getElementById('rmRetryNotifyBtn');
    if(rn) rn.addEventListener('click', function(){
      guardButton(rn, function(){
        return api.retryNotify().then(function(res){
          renderRetryList(res);
        }).catch(function(e){ toast((e&&e.msg)||'重试清单获取失败','err'); });
      });
    });
    /* FIX2：人工重试按事件处理（先列清单→逐事件确认重试，幂等键作用域化） */
    function renderRetryList(res){
      var wrap = document.getElementById('rmRetryList');
      if(!wrap) return;
      if(!res || res.ok===false){ wrap.innerHTML='<p class="rm-card-meta">获取失败：'+((res&&res.error)||'')+'</p>'; return; }
      var list = res.retryable || [];
      if(!list.length){ wrap.innerHTML='<p class="rm-card-meta" style="margin-top:8px">无可重试事件（无 failed/uncertain/dead）。'+((res.note||''))+'</p>'; return; }
      var h='<table class="rm-attach-table" style="margin-top:8px"><tr><th>事件</th><th>状态</th><th>次数</th><th>错误</th><th>操作</th></tr>';
      list.forEach(function(ev){
        h+='<tr><td>'+escapeHtml(ev.event_id)+'</td><td>'+escapeHtml(ev.status)+'</td><td>'+escapeHtml(String(ev.attempts))+'</td>'
          +'<td>'+escapeHtml(ev.error_type||'—')+'</td>'
          +'<td><button type="button" class="rm-btn rm-btn-sm" data-retry-event="'+escapeHtml(ev.event_id)+'">按事件重试</button></td></tr>';
      });
      h+='</table>';
      wrap.innerHTML = h;
      Array.prototype.forEach.call(wrap.querySelectorAll('[data-retry-event]'), function(b){
        b.addEventListener('click', function(){
          guardButton(b, function(){
            var eid = b.getAttribute('data-retry-event');
            var scope = 'notifyRetry:'+eid;
            return api.retryNotify([eid], scopedKey(scope)).then(function(r){
              if(r && r.ok){ toast('已重试：'+eid+(r.requeued?('（重置 '+r.requeued+' 件）'):''),'ok'); clearScopedKey(scope); renderAdmin(); }
              else toast((r&&r.error)||'重试失败','err');
            }).catch(function(e){ toast((e&&(e.msg||e.code))||'重试失败','err'); });
          });
        });
      });
    }
    var sv = document.getElementById('rmSaveSettings');
    if(sv) sv.addEventListener('click', function(){
      guardButton(sv, function(){
        var patch = {retention_done_days:document.getElementById('rmRetDone').value,
          retention_rejected_days:document.getElementById('rmRetRej').value};
        return api.settings(patch, scopedKey('settings')).then(function(res){
          if(res && res.ok){
            toast('清理规则已更新','ok'); clearScopedKey('settings');
            state.adminSettings = { retention_done_days: String(patch.retention_done_days),
              retention_rejected_days: String(patch.retention_rejected_days) };
            renderAdmin();
          }
          else toast((res&&res.error)||'失败','err');
        }).catch(function(e){ toast((e&&(e.msg||e.code))||'失败','err'); });
      });
    });
    Array.prototype.forEach.call(wrap.querySelectorAll('[data-cleanup]'), function(b){
      b.addEventListener('click', function(){
        if(!confirm('登记手动清理结果？Box 原文件须由管理员在 Box 侧自行核实删除；本系统仅登记状态。')) return;
        guardButton(b, function(){
          var attId = b.getAttribute('data-cleanup');
          var scope = 'attachDelete:'+attId;
          return api.attachDelete(attId, '手动清理登记', scopedKey(scope)).then(function(res){
            if(res && res.ok){ toast('已登记手动清理'+(res.duplicate?'（幂等重试）':''),'ok'); clearScopedKey(scope); renderAdmin(); }
            else if(res && res.error==='ALREADY_DELETED') toast('该附件已登记过删除（首次记录保留）','err');
            else toast((res&&res.error)||'失败','err');
          }).catch(function(e){
            if(e && e.code==='ALREADY_DELETED') toast('该附件已登记过删除（首次记录保留）','err');
            else toast((e&&(e.msg||e.code))||'失败','err');
          });
        });
      });
    });
    Array.prototype.forEach.call(wrap.querySelectorAll('[data-extend]'), function(b){
      b.addEventListener('click', function(){
        guardButton(b, function(){
          var attId = b.getAttribute('data-extend');
          var scope = 'attachExtend:'+attId;
          return api.attachExtend(attId, 30, scopedKey(scope)).then(function(res){
            if(res && res.ok){ toast('保留期限已延长 30 天（履历已追加）'+(res.duplicate?'（幂等重试）':''),'ok'); clearScopedKey(scope); renderAdmin(); }
            else toast((res&&res.error)||'失败','err');
          }).catch(function(e){ toast((e&&(e.msg||e.code))||'失败','err'); });
        });
      });
    });
  }).catch(function(e){ handleApiErr(e); });
}

function handleApiErr(e){
  if(apiErr(e)==='SESSION') return;                  /* 代次已变：不提示、不改 DOM（hardReset 已处理） */
  if(apiErr(e)==='NETWORK'){ setGasError('GAS 不可达：'+((e&&e.msg)||e.code||'')); }
  else if(apiErr(e)==='AUTH'){ onAuthFailure('会话已失效，请重新登录'); }
  else {
    var code = String((e && (e.code || e.rmCode)) || '');
    /* NO003-D-FIX2（P1-06-4）：配置门禁/表结构失效 → 明确 STOP（不只是 toast） */
    if(code.indexOf('CONFIG_INVALID') === 0){ applyGateError(code); return; }
    if(code === 'SCHEMA_MIGRATION_REQUIRED'){
      setGasError('业务表结构需迁移：服务端已拒绝写入（SCHEMA_MIGRATION_REQUIRED）。请管理员执行结构迁移后重试。');
      return;
    }
    toast((e&&(e.msg||e.code||e.rmCode))||'操作失败','err');
  }
}

/* ----- 需求详情（P0-03：公开视图不含原始内容） ----- */
var currentDetailId = null;
/* NO003-C v4：详情默认在行下方展开（默认非表示）；兼容旧的弹窗目标 */
function detailBodyEl(){ return document.getElementById('rmInlineBody') || document.getElementById('rmDetailBody'); }
function detailTitleEl(){ return document.getElementById('rmInlineTitle') || document.getElementById('rmDetailTitle'); }
function closeInlineDetail(){
  var el = document.getElementById('rmInlineRow');
  if(el && el.parentNode) el.parentNode.removeChild(el);
  state.inlineId = null;
  state.progCtx = null;
  /* NO003-D（P0-02）：关闭即作废在途请求 —— 迟到响应不得重新打开/回填详情 */
  state.detailSeq++;
  state.currentDetailId = null;
}
/* 详情当前是否仍然「可见且属于该编号」（用于丢弃迟到响应） */
function detailVisible(id){
  var inline = document.getElementById('rmInlineBody');
  if(inline) return state.inlineId === id;
  var ov = document.getElementById('rmDetailOverlay');
  return !!(ov && !ov.hidden);
}
/* v6（用户要求）：详情内每个分区都可折叠（<details>），默认只展开核心信息，
   附件 / 补充说明 / 处理履历默认收起，避免长内容把其他分区挤出视野。 */
function dSec(title, inner, opts){
  opts = opts || {};
  var open = (opts.open === false) ? '' : ' open';
  var count = (opts.count == null) ? '' : '<span class="rm-d-count">' + escapeHtml(String(opts.count)) + '</span>';
  return '<details class="rm-d-section' + (opts.cls ? (' ' + opts.cls) : '') + '"' + open + '>'
    + '<summary class="rm-d-sec-title">' + escapeHtml(title) + count + '</summary>'
    + '<div class="rm-d-sec-body">' + inner + '</div></details>';
}
/* 「全部展开 / 全部收起」按钮状态同步 */
function syncInlineToggleAll(){
  var b = document.getElementById('rmInlineToggleAll');
  if(!b) return;
  var secs = document.querySelectorAll('#rmInlineBody details.rm-d-section');
  if(!secs.length){ b.hidden = true; return; }
  b.hidden = false;
  var allOpen = true;
  Array.prototype.forEach.call(secs, function(d){ if(!d.open) allOpen = false; });
  b.textContent = allOpen ? '全部收起' : '全部展开';
}
function toggleInlineDetail(tr, forceOpen){
  var id = tr.getAttribute('data-id');
  if(!id) return;
  if(state.inlineId === id && !forceOpen){ closeInlineDetail(); return; }
  /* 已展开且 DOM 仍在 → 幂等返回；DOM 已被列表重渲染移除时继续重建（否则会留下空白详情） */
  if(state.inlineId === id && forceOpen && document.getElementById('rmInlineRow')){ return; }
  closeInlineDetail();
  var heads = document.querySelectorAll('table.rm-table thead th').length || 9;
  var row = document.createElement('tr');
  row.id = 'rmInlineRow';
  row.className = 'rm-inline-row';
  var td = document.createElement('td');
  td.colSpan = heads;
  td.innerHTML = '<div class="rm-inline-wrap"><div class="rm-inline-bar">'
    + '<span class="rm-inline-title" id="rmInlineTitle">日次進捗管理｜' + escapeHtml(id) + '</span>'
    + '<span class="rm-inline-actions">'
    + '<button type="button" class="rm-btn rm-btn-sm" id="rmInlineToggleAll">全部收起</button>'
    + '<button type="button" class="rm-btn rm-btn-sm" id="rmInlineClose">收起</button></span></div>'
    + '<div id="rmInlineBody"></div></div>';
  row.appendChild(td);
  tr.parentNode.insertBefore(row, tr.nextSibling);
  state.inlineId = id;
  document.getElementById('rmInlineClose').addEventListener('click', closeInlineDetail);
  document.getElementById('rmInlineToggleAll').addEventListener('click', function(){
    var secs = document.querySelectorAll('#rmInlineBody details.rm-d-section');
    /* NO003-D（6.6）：部分展开时点「全部展开」必须真的展开。
       旧实现按「任意一个已展开」判断 → 部分展开会被判为已全开，点击等于全部收起。 */
    var allOpen = true;
    Array.prototype.forEach.call(secs, function(d){ if(!d.open) allOpen = false; });
    Array.prototype.forEach.call(secs, function(d){ d.open = !allOpen; });
    syncInlineToggleAll();
  });
  openDetail(id, state.rowMap && state.rowMap[id]);
}
/* ==================== NO006-FINAL R2：日次進捗管理（详情） ==================== */
function progJstYmdOfIso(ts){
  if(!ts) return '';
  var t = Date.parse(ts); if(isNaN(t)) return '';
  var d = new Date(t + 9*3600000);
  return d.getUTCFullYear() + '-' + ('0'+(d.getUTCMonth()+1)).slice(-2) + '-' + ('0'+d.getUTCDate()).slice(-2);
}
function fmtJstHm(ts){
  var t = Date.parse(ts); if(isNaN(t)) return '—';
  var d = new Date(t + 9*3600000);
  return ('0'+d.getUTCHours()).slice(-2) + ':' + ('0'+d.getUTCMinutes()).slice(-2);
}
function progressActionLabel(e){
  var a = String((e && e.action) || '');
  if(a === 'create') return '申請登録（起票）';
  if(a === 'transition'){
    var f = STATUS[e.from_status] || e.from_status || '';
    var t = STATUS[e.to_status] || e.to_status || '';
    return '状態変更' + ((f || t) ? '：' + f + ' → ' + t : '');
  }
  var map = { public_status:'公開状態の設定', public_summary:'公開概要の設定', priority:'優先度の変更',
    expected_date:'希望対応日の登録', special_hold:'特別保留の設定', attach_cleanup:'添付の整理',
    attach_delete:'添付の削除登録', attach_extend:'添付の保留延長' };
  return map[a] || ('操作：' + (a || '—'));
}
function progressTimelineHtml(res, limit){
  var items = [];
  (res.progress || []).forEach(function(p){ items.push({ kind:'progress', date:p.work_date || '', ts:p.ts || '', p:p }); });
  (res.events || []).forEach(function(e){ items.push({ kind:'event', date:progJstYmdOfIso(e.ts) || '—', ts:e.ts || '', e:e }); });
  items.sort(function(a, b){
    if(a.date !== b.date) return String(b.date).localeCompare(String(a.date));
    if(a.kind !== b.kind) return a.kind === 'progress' ? -1 : 1;
    return String(b.ts).localeCompare(String(a.ts));
  });
  var total = items.length;
  if(!total){
    return { html: '<p class="rm-card-meta">進捗記録はまだありません。上のフォームから追加できます（作業のない日は記録不要です）。</p>', total:0 };
  }
  var shown = items.slice(0, Math.max(1, limit || 20));
  var html = '';
  var curDate = null, openDay = false;
  shown.forEach(function(it){
    if(it.date !== curDate){
      if(openDay) html += '</div>';
      curDate = it.date;
      html += '<div class="rm-prog-day"><div class="rm-prog-day-head">' + escapeHtml(curDate || '—') + '</div>';
      openDay = true;
    }
    if(it.kind === 'progress'){
      var p = it.p;
      html += '<div class="rm-prog-item is-manual">'
        + '<div class="rm-prog-meta"><span class="rm-prog-tag">手動進捗</span>'
        + '<span class="rm-prog-who">' + escapeHtml(p.operator_name || '—') + '</span>'
        + '<span class="rm-prog-when">記録 ' + escapeHtml(fmtJstHm(p.ts)) + '</span></div>'
        + '<div class="rm-prog-content">' + escapeHtml(p.content || '').replace(/\n/g, '<br>') + '</div>'
        + (p.blocker ? '<div class="rm-prog-field"><span class="rm-prog-fl">現在の問題・ブロック</span>' + escapeHtml(p.blocker) + '</div>' : '')
        + (p.next ? '<div class="rm-prog-field"><span class="rm-prog-fl">次のステップ</span>' + escapeHtml(p.next) + '</div>' : '')
        + '</div>';
    } else {
      var e = it.e;
      html += '<div class="rm-prog-item is-sys">'
        + '<div class="rm-prog-meta"><span class="rm-prog-tag is-sys">システム</span>'
        + '<span class="rm-prog-who">' + escapeHtml(e.operator_name || '—') + '</span>'
        + '<span class="rm-prog-when">' + escapeHtml(fmtDateTime(e.ts)) + '</span></div>'
        + '<div class="rm-prog-content">' + escapeHtml(progressActionLabel(e))
        + (e.reason ? ' <span class="rm-prog-reason">（' + escapeHtml(e.reason) + '）</span>' : '') + '</div></div>';
    }
  });
  if(openDay) html += '</div>';
  if(total > shown.length){
    html += '<div class="rm-prog-more"><button type="button" class="rm-btn rm-btn-sm" data-prog-more="1">さらに表示（残り ' + (total - shown.length) + ' 件）</button></div>';
  }
  return { html: html, total: total };
}
function buildDetailOpsHtml(r, isAdminNow){
  var html = '<div class="rm-admin-actions">';
  html += '<button type="button" class="rm-btn rm-btn-sm" data-act="comment">补充说明</button>';
  html += '<button type="button" class="rm-btn rm-btn-sm" data-act="attach">登记附件</button>';
  if(isAdminNow){
    html += '<span style="flex-basis:100%"></span>';
    html += '<button type="button" class="rm-btn rm-btn-sm rm-btn-primary" data-op="accept">受理（等待开发）</button>';
    html += '<button type="button" class="rm-btn rm-btn-sm" data-op="need_info">要求补充</button>';
    html += '<button type="button" class="rm-btn rm-btn-sm" data-op="reject">不受理…</button>';
    html += '<button type="button" class="rm-btn rm-btn-sm" data-op="priority">优先级…</button>';
    html += '<button type="button" class="rm-btn rm-btn-sm" data-op="expected_date">预计日期…</button>';
    html += '<button type="button" class="rm-btn rm-btn-sm" data-op="transition">状态变更…</button>';
    html += '<button type="button" class="rm-btn rm-btn-sm" data-op="public_summary">公开摘要…</button>';
    html += '<button type="button" class="rm-btn rm-btn-sm" data-op="public_status">公开状态…</button>';
    if(r.status === 'DONE' || r.status === 'REJECTED') html += '<button type="button" class="rm-btn rm-btn-sm" data-op="reopen">重新开启</button>';
    html += '<button type="button" class="rm-btn rm-btn-sm" data-op="special_hold">' + ((r.special_hold === true || r.special_hold === 'TRUE') ? '取消特殊保留' : '特殊保留') + '</button>';
  }
  html += '</div>';
  return html;
}
function buildProgressDetailHtml(res, id, opts){
  var r = res.request || {}, u = res.user || {}, o = opts || {};
  var isAdminNow = !!(state.user && state.user.is_admin);
  var html = '<div class="rm-prog-head">';
  html += '<div class="rm-d-head">'
    + '<span class="rm-status ' + rowStatusClass(r) + '">' + escapeHtml(STATUS[r.status] || rowStatusLabel(r)) + '</span>'
    + '<span class="rm-chip chip-dept">' + escapeHtml(r.dept || '—') + '</span>'
    + '<span class="rm-chip chip-tool">' + escapeHtml(r.tool || '—') + '</span>'
    + '<span class="rm-chip chip-type">' + escapeHtml(r.type || '—') + '</span>'
    + (r.priority && r.priority !== 'normal' ? '<span class="rm-chip chip-pri pri-' + escapeHtml(r.priority) + '">優先度:' + escapeHtml(PRIORITIES[r.priority]) + '</span>' : '')
    + (r.reopened_count ? '<span class="rm-chip chip-date">再開 ×' + escapeHtml(String(r.reopened_count)) + '</span>' : '')
    + ((r.special_hold === true || r.special_hold === 'TRUE') ? '<span class="rm-chip chip-date">特別保留</span>' : '')
    + '</div>';
  html += '<div class="rm-d-title">' + escapeHtml(r.title || '—') + '</div>';
  html += '<dl class="rm-d-kv rm-prog-kv">'
    + '<dt>需求编号</dt><dd>' + escapeHtml(r.id || id) + '</dd>'
    + '<dt>所属课室</dt><dd>' + escapeHtml(r.dept || '—') + '</dd>'
    + '<dt>担当</dt><dd>' + escapeHtml(r.assignee_name || '—') + '</dd>'
    + '<dt>現在の状態</dt><dd>' + escapeHtml(STATUS[r.status] || r.status || '—') + '</dd>'
    + '<dt>申請者</dt><dd>' + escapeHtml(r.applicant_name || '—') + '（' + escapeHtml(r.applicant_email || '—') + '）</dd>'
    + '<dt>申請日</dt><dd>' + escapeHtml(fmtYmd(r.created_at)) + '</dd>'
    + (r.due_date ? '<dt>希望完成日</dt><dd>' + escapeHtml(fmtYmd(r.due_date)) + '</dd>' : '')
    + (r.expected_date ? '<dt>預計対応日</dt><dd>' + escapeHtml(fmtYmd(r.expected_date)) + '</dd>' : '')
    + '</dl>';
  html += '</div>';
  if(isAdminNow){
    html += '<section class="rm-prog-add">'
      + '<h3 class="rm-prog-h">進捗記録追加</h3>'
      + '<form id="rmProgForm" novalidate>'
      + '<div class="rm-prog-form-row">'
      + '<label class="rm-field"><span class="rm-field-label">作業日（JST） <em>*</em></span>'
      + '<input type="date" id="rmProgDate" class="rm-input" value="' + escapeHtml(o.today || '') + '" max="' + escapeHtml(o.today || '') + '" required></label>'
      + '<div class="rm-prog-recorder"><span class="rm-field-label">記録者（サーバー確認済み）</span>'
      + '<b>' + escapeHtml(u.name || (state.user && state.user.name) || '—') + '</b>'
      + '<span class="rm-prog-note">入力時刻はサーバーで自動記録されます</span></div>'
      + '</div>'
      + '<label class="rm-field"><span class="rm-field-label">作業内容 <em>*</em></span>'
      + '<textarea id="rmProgContent" class="rm-input" rows="3" maxlength="2000" placeholder="行った作業・進捗（必須）" required></textarea></label>'
      + '<div class="rm-prog-form-row">'
      + '<label class="rm-field"><span class="rm-field-label">現在の問題・ブロック（任意）</span>'
      + '<input type="text" id="rmProgBlocker" class="rm-input" maxlength="1000" placeholder="ブロッカー等（任意）"></label>'
      + '<label class="rm-field"><span class="rm-field-label">次のステップ（任意）</span>'
      + '<input type="text" id="rmProgNext" class="rm-input" maxlength="1000" placeholder="次に行うこと（任意）"></label>'
      + '</div>'
      + '<div class="rm-form-actions"><span class="rm-prog-msg" id="rmProgMsg" role="status"></span>'
      + '<button type="submit" class="rm-btn rm-btn-primary" id="rmProgSubmit">進捗を追加</button></div>'
      + '</form></section>';
  } else {
    html += '<div class="rm-prog-readonly-note">進捗記録の追加は管理者のみ可能です（閲覧範囲は従来の権限に従います）。</div>';
  }
  var tl = progressTimelineHtml(res, o.limit || 20);
  html += '<section class="rm-prog-history-wrap"><h3 class="rm-prog-h">進捗履歴</h3>'
    + '<div id="rmProgTimeline">' + tl.html + '</div></section>';
  html += '<details class="rm-d-section rm-orig-sec" id="rmOrigSec" data-open="0">'
    + '<summary class="rm-d-sec-title">原始申請（本文・添付・補足説明）</summary>'
    + '<div class="rm-d-sec-body" id="rmOrigBody"><div class="rm-d-loading rm-orig-placeholder">展開すると読み込みます（元の申請内容は変更されません）…</div></div></details>';
  html += '<details class="rm-d-section" id="rmDetailOpsSec">'
    + '<summary class="rm-d-sec-title">操作</summary><div class="rm-d-sec-body">' + buildDetailOpsHtml(r, isAdminNow) + '</div></details>';
  return html;
}
function renderOrigDetail(host, ores, id){
  var r = ores.request || {};
  var html = '<div class="rm-orig-grid"><dl class="rm-d-kv">'
    + '<dt>申請者</dt><dd>' + escapeHtml(r.applicant_name || '—') + '（' + escapeHtml(r.applicant_email || '—') + '）</dd>'
    + '<dt>申請時間</dt><dd>' + fmtDateTime(r.created_at) + '</dd>'
    + '<dt>受理担当</dt><dd>' + escapeHtml(r.assignee_name || '—') + '（' + escapeHtml(r.assignee_email || '—') + '）</dd>'
    + '<dt>所属課室</dt><dd>' + escapeHtml(r.dept || '—') + '</dd>'
    + '<dt>対象ツール</dt><dd>' + escapeHtml(r.tool || '—') + '</dd>'
    + '<dt>申請種別</dt><dd>' + escapeHtml(r.type || '—') + '</dd>'
    + (r.urgency ? '<dt>緊急度</dt><dd>' + escapeHtml(r.urgency) + '</dd>' : '')
    + (r.due_date ? '<dt>希望完成日</dt><dd>' + escapeHtml(fmtYmd(r.due_date)) + '</dd>' : '')
    + (r.expected_date ? '<dt>預計対応日</dt><dd>' + escapeHtml(fmtYmd(r.expected_date)) + '</dd>' : '')
    + (r.deliverable_url ? '<dt>納品リンク</dt><dd><a href="' + escapeHtml(r.deliverable_url) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(r.deliverable_url) + '</a></dd>' : '')
    + (r.completed_at ? '<dt>完了日時</dt><dd>' + fmtDateTime(r.completed_at) + '</dd>' : '')
    + (r.release_version ? '<dt>リリース版</dt><dd>' + escapeHtml(r.release_version) + '</dd>' : '')
    + (r.reject_reason ? '<dt>不受理理由</dt><dd>' + escapeHtml(r.reject_reason) + '</dd>' : '')
    + '</dl>';
  html += '<div class="rm-orig-sec-block"><h4>公開概要（他のユーザーにも表示）</h4><div class="rm-c-body">'
    + escapeHtml(r.public_summary || '（未設定：他のユーザーには番号・ツール・課室・公開状態のみ表示）') + '</div></div>';
  html += '<div class="rm-orig-sec-block"><h4>現在の問題</h4><div class="rm-c-body">' + escapeHtml(r.problem || '—') + '</div></div>';
  html += '<div class="rm-orig-sec-block"><h4>期待する改善</h4><div class="rm-c-body">' + escapeHtml(r.improve || '—') + '</div></div>';
  if(r.dev_result) html += '<div class="rm-orig-sec-block"><h4>開発結果</h4><div class="rm-c-body">' + escapeHtml(r.dev_result) + '</div></div>';
  if(r.verify_result) html += '<div class="rm-orig-sec-block"><h4>現場検証</h4><div class="rm-c-body">' + escapeHtml(r.verify_result) + '</div></div>';
  var att = ores.attachments || [];
  var attHtml = '';
  if(att.length){
    attHtml += '<table class="rm-attach-table"><tr><th>Box リンク</th><th>元のファイル名</th><th>サイズ</th><th>状態</th><th>登録日</th></tr>';
    att.forEach(function(a){
      var isDeleted = a.status === 'admin_deleted';
      attHtml += '<tr><td>' + (isDeleted ? '<span class="rm-a-status-admin_deleted">' + escapeHtml(a.url) + '</span>' : '<a href="' + escapeHtml(a.url) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(a.url) + '</a>') + '</td>';
      attHtml += '<td>' + escapeHtml(a.original_name || '—') + '</td><td>' + escapeHtml(a.size || '—') + '</td>';
      attHtml += '<td><span class="rm-a-status-' + escapeHtml(a.status) + '">' + (isDeleted ? '管理者登録済み削除' : '登録済み') + '</span></td>';
      attHtml += '<td>' + escapeHtml(fmtDate(a.registered_at)) + '</td></tr>';
    });
    attHtml += '</table>';
  } else {
    attHtml += '<p class="rm-card-meta">添付はまだありません（添付なしの申請も可能。登録後も追加できます）。</p>';
  }
  attHtml += '<div class="rm-admin-actions" style="margin-top:10px"><button type="button" class="rm-btn rm-btn-sm" data-act="attach">＋ 添付登録（Box リンク）</button></div>';
  html += '<div class="rm-orig-sec-block"><h4>添付（BOX_LINK_MODE）</h4>' + attHtml + '</div>';
  var cmts = ores.comments || [];
  var cmtHtml = '';
  if(cmts.length){
    cmts.forEach(function(c){
      cmtHtml += '<div class="rm-c-item"><div class="rm-c-meta">' + escapeHtml(fmtDateTime(c.ts)) + ' · '
        + escapeHtml(c.author_name) + (c.role === 'admin' ? ' <span class="rm-c-role-admin">[管理者]</span>' : '') + '</div>'
        + '<div class="rm-c-body">' + escapeHtml(c.body) + '</div></div>';
    });
  } else {
    cmtHtml += '<p class="rm-card-meta">補足説明はまだありません。</p>';
  }
  cmtHtml += '<div class="rm-admin-actions" style="margin-top:8px"><button type="button" class="rm-btn rm-btn-sm" data-act="comment">＋ 補足説明</button></div>';
  html += '<div class="rm-orig-sec-block"><h4>補足説明 / 追加資料</h4>' + cmtHtml + '</div></div>';
  host.innerHTML = html;
  Array.prototype.forEach.call(host.querySelectorAll('[data-act]'), function(b){
    var act = b.getAttribute('data-act');
    if(act === 'attach') b.addEventListener('click', function(){ openAttachModal(id); });
    if(act === 'comment') b.addEventListener('click', function(){ openCommentModal(id); });
  });
}
function submitProgressForm(id, res){
  if(!res) return;
  if(submitProgressForm.busy) return;
  var contentEl = document.getElementById('rmProgContent');
  var dateEl = document.getElementById('rmProgDate');
  var blockerEl = document.getElementById('rmProgBlocker');
  var nextEl = document.getElementById('rmProgNext');
  var msgEl = document.getElementById('rmProgMsg');
  var btn = document.getElementById('rmProgSubmit');
  function msg(t, ok){
    if(msgEl){ msgEl.textContent = t || ''; msgEl.className = 'rm-prog-msg' + (t ? (ok ? ' is-ok' : ' is-err') : ''); }
  }
  var content = contentEl ? String(contentEl.value || '').trim() : '';
  if(!content){ msg('作業内容を入力してください', false); if(contentEl) contentEl.focus(); return; }
  var workDate = (dateEl && dateEl.value) ? String(dateEl.value) : jstTodayYmd();
  if(!/^\d{4}-\d{2}-\d{2}$/.test(workDate)){ msg('作業日の形式が正しくありません（YYYY-MM-DD）', false); return; }
  if(workDate > jstTodayYmd()){ msg('作業日に未来日は指定できません', false); return; }
  var blocker = blockerEl ? String(blockerEl.value || '').trim() : '';
  var next = nextEl ? String(nextEl.value || '').trim() : '';
  if(progFormTarget !== id || !progFormKey){ progFormKey = genFormKey(); progFormTarget = id; }
  var key = progFormKey;
  submitProgressForm.busy = true;
  if(btn){ btn.disabled = true; btn.textContent = '追加中…'; }
  msg('');
  var t0 = (global.performance && performance.now) ? performance.now() : 0;
  var gen = state.gen;
  api.progressAdd(id, { work_date: workDate, content: content, blocker: blocker, next: next }, key).then(function(out){
    if(gen !== state.gen) return;
    if(out && out.ok){
      toast(out.duplicate ? '既に登録済みの進捗です（冪等再試行）' : '進捗記録を追加しました', 'ok');
      progFormKey = null; progFormTarget = null;
      if(out.entry){
        res.progress = res.progress || [];
        var exists = res.progress.some(function(p){ return p.id && p.id === out.entry.id; });
        if(!exists) res.progress.push(out.entry);
        res.progress.sort(function(a, b){
          return String(b.work_date).localeCompare(String(a.work_date)) || String(b.ts).localeCompare(String(a.ts));
        });
        var tl = document.getElementById('rmProgTimeline');
        if(tl && state.progCtx && state.progCtx.id === id){
          var tlOut = progressTimelineHtml(res, state.progCtx.limit || 20);
          tl.innerHTML = tlOut.html;
        }
      }
      if(contentEl) contentEl.value = '';
      if(blockerEl) blockerEl.value = '';
      if(nextEl) nextEl.value = '';
      msg('追加しました（作業日：' + workDate + '）', true);
      rmPerf('progress_add', t0, { duplicate: !!out.duplicate });
    } else {
      var err = (out && out.error) || '追加に失敗しました';
      if(err === 'UNAUTHORIZED' || err === 'AUTH_NOT_CONFIGURED' || err === 'AUTH_UNAVAILABLE'){ rejectMsg(err, '進捗'); }
      msg('追加に失敗しました：' + err + '（入力内容は保持しています。再試行できます）', false);
    }
  }).catch(function(e){
    if(gen !== state.gen) return;
    if(apiErr(e) === 'SESSION') return;
    if(apiErr(e) === 'AUTH'){ onAuthFailure('会话已失效，请重新登录'); return; }
    if(apiErr(e) === 'NETWORK'){
      msg('通信エラー：登録結果を確認できませんでした。履歴を確認のうえ、同じ内容のまま再送信すると二重登録を防いで再試行します。', false);
    } else {
      msg('エラー：' + ((e && (e.msg || e.code || e.rmCode)) || '通信エラー'), false);
    }
  }).then(function(){
    if(gen === state.gen){
      submitProgressForm.busy = false;
      if(btn){ btn.disabled = false; btn.textContent = '進捗を追加'; }
    }
  });
}
function openDetail(id, seed){
  var seq = ++state.detailSeq;
  state.currentDetailId = id;
  if(!document.getElementById('rmInlineBody') && !seed) openModal('rmDetailOverlay');
  function stale(){ return seq !== state.detailSeq || state.currentDetailId !== id || !detailVisible(id); }
  if(seed){
    detailTitleEl().textContent = '日次進捗管理｜' + id;
    detailBodyEl().innerHTML = '<div class="rm-d-head">'
      + '<span class="rm-status ' + rowStatusClass(seed) + '">' + escapeHtml(rowStatusLabel(seed)) + '</span>'
      + '<span class="rm-chip chip-dept">' + escapeHtml(seed.dept) + '</span>'
      + '<span class="rm-chip chip-tool">' + escapeHtml(seed.tool) + '</span>'
      + '<span class="rm-chip chip-type">' + escapeHtml(seed.type) + '</span></div>'
      + '<div class="rm-d-title">' + escapeHtml(rowTitle(seed)) + '</div>'
      + '<div class="rm-d-loading">日次進捗を読み込み中…（サーバー確認のため数秒かかることがあります）</div>';
    if(!document.getElementById('rmInlineBody')) openModal('rmDetailOverlay');
  }
  function detailFail(msg){
    var b = detailBodyEl();
    if(b && /rm-d-loading/.test(b.innerHTML)){
      b.innerHTML = '<div class="rm-d-loading" style="animation:none;border-color:#fca5a5;background:#fef2f2;color:#b91c1c">'
        + '進捗の読み込みに失敗しました：' + escapeHtml(String(msg || '未知错误')) + '<br><span style="font-weight:400">閉じてから再試行してください。継続して失敗する場合は管理者へ連絡してください。</span></div>';
    }
  }
  var t0 = (global.performance && performance.now) ? performance.now() : 0;
  return api.progressView(id).then(function(res){
    if(stale()) return;
    if(!res || res.ok === false){
      detailFail((res && res.error) || '读取失败');
      toast('進捗を読み込めませんでした：' + ((res && res.error) || ''), 'err');
      return;
    }
    detailTitleEl().textContent = '日次進捗管理｜' + id;
    var body = detailBodyEl();
    if(!res.full){
      var r0 = res.request || {};
      var h0 = '<div class="rm-d-head"><span class="rm-status ' + rowStatusClass(r0) + '">' + escapeHtml(rowStatusLabel(r0)) + '</span>'
        + '<span class="rm-chip chip-dept">' + escapeHtml(r0.dept || '—') + '</span>'
        + '<span class="rm-chip chip-tool">' + escapeHtml(r0.tool || '—') + '</span>'
        + '<span class="rm-chip chip-type">' + escapeHtml(r0.type || '—') + '</span></div>';
      h0 += '<div class="rm-d-title">' + escapeHtml(rowTitle(r0)) + '</div>';
      h0 += dSec('公開概要', '<div class="rm-c-body">' + escapeHtml(r0.public_summary || '（申請概要未公開）') + '</div>');
      h0 += dSec('申請情報（公開範囲）',
        '<dl class="rm-d-kv">'
        + '<dt>需求编号</dt><dd>' + escapeHtml(r0.id) + '</dd>'
        + '<dt>申請時間</dt><dd>' + fmtDateTime(r0.created_at) + '</dd>'
        + '<dt>所属課室</dt><dd>' + escapeHtml(r0.dept) + '</dd>'
        + '<dt>対象ツール</dt><dd>' + escapeHtml(r0.tool) + '</dd>'
        + '<dt>申請種別</dt><dd>' + escapeHtml(r0.type) + '</dd>'
        + '<dt>公開状態</dt><dd>' + escapeHtml(publicStatusOf(r0)) + '</dd>'
        + '</dl>');
      h0 += '<div class="rm-card-meta" style="margin-top:10px">該当需求は他のユーザーの申請です。一般ユーザーは公開概要と公開状態のみ閲覧できます（詳細・進捗・添付・履歴は非公開）。</div>';
      body.innerHTML = h0;
      syncInlineToggleAll();
      state.currentDetailId = id;
      if(!document.getElementById('rmInlineBody')) openModal('rmDetailOverlay');
      rmPerf('open_detail_progress', t0, { full:false });
      return;
    }
    var progLimit = 20;
    body.innerHTML = buildProgressDetailHtml(res, id, { today: jstTodayYmd(), limit: progLimit });
    state.progCtx = { id: id, res: res, limit: progLimit };
    syncInlineToggleAll();
    Array.prototype.forEach.call(body.querySelectorAll('details.rm-d-section'), function(d){
      d.addEventListener('toggle', syncInlineToggleAll);
    });
    var origSec = document.getElementById('rmOrigSec');
    var origBody = document.getElementById('rmOrigBody');
    function loadOriginal(){
      if(!origBody || origBody.getAttribute('data-loading') === '1' || origBody.getAttribute('data-loaded') === '1') return;
      origBody.setAttribute('data-loading', '1');
      origBody.innerHTML = '<div class="rm-d-loading">原始申請を読み込み中…</div>';
      api.get(id).then(function(ores){
        if(!document.body.contains(origBody)) return;
        origBody.removeAttribute('data-loading');
        if(!ores || ores.ok === false){
          origBody.innerHTML = '<div class="rm-d-loading" style="animation:none;border-color:#fca5a5;background:#fef2f2;color:#b91c1c">原始申請の読み込みに失敗しました：' + escapeHtml((ores && ores.error) || '') + '</div>';
          return;
        }
        renderOrigDetail(origBody, ores, id);
        origBody.setAttribute('data-loaded', '1');
      }).catch(function(e){
        if(!document.body.contains(origBody)) return;
        origBody.removeAttribute('data-loading');
        origBody.innerHTML = '<div class="rm-d-loading" style="animation:none;border-color:#fca5a5;background:#fef2f2;color:#b91c1c">通信エラー：' + escapeHtml((e && (e.msg || e.code)) || '読み込み失敗') + '</div>';
      });
    }
    if(origSec) origSec.addEventListener('toggle', function(){ if(origSec.open) loadOriginal(); });
    Array.prototype.forEach.call(body.querySelectorAll('[data-act]'), function(b){
      var act = b.getAttribute('data-act');
      if(act === 'attach') b.addEventListener('click', function(){ openAttachModal(id); });
      if(act === 'comment') b.addEventListener('click', function(){ openCommentModal(id); });
    });
    Array.prototype.forEach.call(body.querySelectorAll('[data-op]'), function(b){
      b.addEventListener('click', function(){ openAdminModal(id, b.getAttribute('data-op'), res.request); });
    });
    var pf = document.getElementById('rmProgForm');
    if(pf) pf.addEventListener('submit', function(ev){ ev.preventDefault(); submitProgressForm(id, res); });
    var tl = document.getElementById('rmProgTimeline');
    if(tl){
      tl.addEventListener('click', function(ev){
        var btn = ev.target && ev.target.closest ? ev.target.closest('[data-prog-more]') : null;
        if(!btn) return;
        if(!state.progCtx || state.progCtx.id !== id) return;
        state.progCtx.limit = (state.progCtx.limit || 20) + 20;
        var out = progressTimelineHtml(res, state.progCtx.limit);
        tl.innerHTML = out.html;
      });
    }
    state.currentDetailId = id;
    if(!document.getElementById('rmInlineBody')) openModal('rmDetailOverlay');
    rmPerf('open_detail_progress', t0, { full:true, progress:(res.progress || []).length, events:(res.events || []).length });
  }).catch(function(e){
    if(stale()) return;
    detailFail(apiErr(e) || '网络异常');
    handleApiErr(e);
  });
}

/* 刷新后重新显示原详情：行还在 → 重新展开行内详情；行不在了 → 回落弹窗 */
function reopenDetail(id){
  var tr = document.querySelector('#rmListView tbody tr.rm-card[data-id="' + id + '"]');
  if(tr){ toggleInlineDetail(tr, true); return; }
  openDetail(id, (state.rowMap && state.rowMap[id]) || null);
}
/* ----- 幂等键管理（P0-04：失败重试复用同一键，成功后才换新） ----- */
function genFormKey(){ return 'FRM-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2,8); }
/* FIX2：作用域幂等键（按钮型操作：失败/网络异常重试复用同键；成功后换新键） */
var actionKeyMap = {};
function scopedKey(scope){ if(!actionKeyMap[scope]) actionKeyMap[scope] = genFormKey(); return actionKeyMap[scope]; }
function clearScopedKey(scope){ delete actionKeyMap[scope]; }
/* FIX2：按钮在处理中禁止重复点击 */
function guardButton(btn, fn){
  if(btn.disabled) return;
  btn.disabled = true;
  Promise.resolve(fn()).catch(function(){}).then(function(){ btn.disabled = false; });
}
var newFormKey = null;
var attachKey = null, attachKeyTarget = null;
var commentKey = null, commentKeyTarget = null;
var adminKey = null, adminKeySig = null;
var noteKey = null;
var progFormKey = null, progFormTarget = null;

/* ----- 新需求申请（P1 课室锁定本人课室；管理员可选） ----- */
/* NO003-C v4：课室 = 所选工具的归属课室（默认 共通，可自由切换）；工具只显示该课室的工具；
   申请类型默认第一项；新工具开发 → 工具只有「その他」。 */
function fillSelect(el, list){
  if(!el) return;
  var sig = list.join('\u0001');
  if(el.getAttribute('data-sig') === sig) return;
  var prev = el.value;
  el.innerHTML = '';
  list.forEach(function(x){ el.add(new Option(x,x)); });
  el.setAttribute('data-sig', sig);
  if(list.indexOf(prev) >= 0) el.value = prev;
  else if(list.length) el.value = list[0];
}
function refreshToolOptions(){
  var dept = document.getElementById('nDept').value;
  var type = document.getElementById('nType').value;
  var list = toolsFor(dept, type);
  var t = document.getElementById('nTool');
  var sig = dept + '\u0001' + type;
  if(t.getAttribute('data-sig') !== sig){
    var prev = t.value;
    t.innerHTML = '';
    list.forEach(function(x){ t.add(new Option(x,x)); });
    t.setAttribute('data-sig', sig);
    if(list.indexOf(prev) >= 0) t.value = prev;
    else if(list.length) t.value = list[0];
  }
  var hint = document.getElementById('nToolHint');
  if(hint){
    hint.textContent = (type === NEW_TOOL_TYPE)
      ? '新工具开发：工具尚不存在，仅可选「その他」'
      : ('仅显示「' + dept + '」的工具（' + list.length + ' 个）');
  }
}
function openNewModal(){
  if(!state.user){ toast('请先登录','err'); return; }
  state.formSeq++;                     /* NO003-D-FIX2：本次打开的表单代号 */
  var cfg = state.cfg || {};
  var deptSel = document.getElementById('nDept');
  var typeSel = document.getElementById('nType');
  var urgSel  = document.getElementById('nUrgency');
  fillSelect(deptSel, cfg.depts || DEPTS);
  fillSelect(typeSel, cfg.req_types || REQ_TYPES);
  fillSelect(urgSel,  cfg.urgencies || URGENCIES);
  /* 新表单（不是失败重试）才重置为默认值：课室=共通 / 类型=第一项 / 紧急度=通常 */
  var freshForm = !newFormKey;
  if(freshForm){
    deptSel.value = '共通';
    var types = cfg.req_types || REQ_TYPES;
    typeSel.value = types[0];                       /* 第一个项目（BUG修复） */
    urgSel.value = (cfg.urgencies || URGENCIES)[0]; /* 「通常」 */
  }
  refreshToolOptions();
  var noteEl = document.getElementById('rmFormNote');
  if(noteEl) noteEl.open = false;              /* 说明默认收起 */
  if(!newFormKey) newFormKey = genFormKey();   /* 失败重试复用；成功后重置 */
  var keyEl = document.getElementById('nIdemKey');
  if(keyEl) keyEl.textContent = newFormKey;
  openModal('rmNewOverlay');
}
var submitting = false;
function submitNew(ev){
  ev.preventDefault();
  if(submitting) return;
  var perfT0 = (global.performance && performance.now) ? performance.now() : 0;
  if(!newFormKey) newFormKey = genFormKey();
  var data = {
    dept:document.getElementById('nDept').value, tool:document.getElementById('nTool').value,
    type:document.getElementById('nType').value, due_date:document.getElementById('nDue').value||'',
    urgency:document.getElementById('nUrgency').value||'',
    deliverable_url:(document.getElementById('nDeliverable').value||'').trim(),
    title:document.getElementById('nTitle').value, problem:document.getElementById('nProblem').value,
    improve:document.getElementById('nImprove').value,
    client_request_id: newFormKey
  };
  if(!data.title.trim()||!data.problem.trim()||!data.improve.trim()){ toast('必填字段未填写','err'); return; }
  submitting = true;
  var btn = document.getElementById('rmNewSubmit');
  btn.disabled = true; btn.textContent = '提交中…';
  var submitKey = newFormKey;
  /* NO003-D-FIX2（P0-04-6 / P1-06-5）：捕获不可变的会话代次与表单代号。
     · 旧身份的响应不得关闭/刷新新身份的界面；
     · 用户在等待期间重新打开了新建表单 → 不得把新表单关掉或重置。 */
  var gen = state.gen, formSeq = state.formSeq;
  api.create(data).then(function(res){
    if(gen !== state.gen) return;                    /* 身份已变：完全静默 */
    if(res && res.ok){    /* 成功提示仅在服务端确认后（P0-01） */
      toast('已提交：'+(res.id||'')+(res.duplicate?'（幂等重试，返回原需求）':''),'ok');
      if(submitKey === newFormKey) newFormKey = null;   /* 成功后才换新键 */
      if(formSeq === state.formSeq){
        closeModal('rmNewOverlay');
        var nf = document.getElementById('rmNewForm'); if(nf) nf.reset();
      }
      /* NO006-FINAL R2 性能：服务端返回该行 DTO → 本地插入并重绘（不再全量 rmInit） */
      if(res.row && state.allRows && (res.id || res.row.id)){
        var rid = res.id || res.row.id;
        if(!getRowById(rid)) state.allRows.push(res.row);
        state.allStats = computeStats(state.allRows);
        state.loadedAt = Date.now();
        if(state.tab === 'list' || state.tab === 'mine'){ renderList(); }
        else { invalidateAll(); refreshNow(true); }
        rmPerf('submit_request', perfT0, { local_row: true, duplicate: !!res.duplicate });
      } else {
        invalidateAll();                       /* NO003-D：提交后立即取最新数据（不吃旧快照） */
        refreshNow(true);
        rmPerf('submit_request', perfT0, { fallback_refresh: true });
      }
    } else {
      var err = (res && res.error) || '提交失败';
      if(formSeq === state.formSeq) rejectMsg(err, '提交');
      /* 保持 newFormKey 与表单内容 → 重试同键（P0-04） */
    }
  }).catch(function(e){
    if(apiErr(e)==='SESSION' || gen !== state.gen) return;
    if(apiErr(e)==='NETWORK'){ setGasError('GAS 不可达：提交未确认。请网络恢复后重试——将复用同一幂等键，不会产生重复需求。'); }
    else if(apiErr(e)==='AUTH'){ onAuthFailure('会话已失效，请重新登录'); }
    else toast((e&&(e.msg||e.code||e.rmCode))||'提交失败','err');
  }).then(function(){
    if(gen !== state.gen) return;                    /* 旧身份不得改写新身份的按钮状态 */
    btn.disabled=false; btn.textContent='提交申请'; submitting=false;
  });
}

/* ----- 附件登记（P0-04 幂等键） ----- */
function openAttachModal(requestId){
  if(attachKeyTarget!==requestId || !attachKey){ attachKey = genFormKey(); attachKeyTarget = requestId; }
  document.getElementById('rmAttachForm').reset();
  openModal('rmAttachOverlay');
}
function submitAttach(ev){
  ev.preventDefault();
  if(submitAttach.busy) return;
  var data = { url:document.getElementById('aUrl').value, original_name:document.getElementById('aName').value,
    size:document.getElementById('aSize').value, note:document.getElementById('aNote').value };
  var v = validateBoxUrl(data.url);
  if(!v.ok){ toast('Box 链接校验失败：'+v.reason,'err'); return; }
  submitAttach.busy = true;
  /* NO003-D-FIX1：捕获调用瞬间的目标/键，回调不再读可变全局 */
  var attachTargetId = attachKeyTarget, attachIdemKey = attachKey;
  var gen = state.gen;                       /* NO003-D-FIX2（P0-04-6） */
  api.attach(attachTargetId, data, attachIdemKey).then(function(res){
    if(gen !== state.gen) return;            /* 旧身份：不提示、不重开详情 */
    if(res && res.ok){
      toast('附件已登记（显示「已登记链接／待确认」）'+(res.duplicate?'（幂等重试）':''),'ok');
      if(attachIdemKey === attachKey) attachKey = null;
      closeModal('rmAttachOverlay');
      if(state.currentDetailId === attachTargetId) reopenDetail(attachTargetId);
    } else rejectMsg((res&&res.error)||'登记失败','附件登记');
  }).catch(function(e){ if(gen === state.gen) handleApiErr(e); })
  .then(function(){ if(gen === state.gen) submitAttach.busy = false; });
}

/* ----- 补充说明（P0-04 幂等键） ----- */
function openCommentModal(requestId){
  if(commentKeyTarget!==requestId || !commentKey){ commentKey = genFormKey(); commentKeyTarget = requestId; }
  document.getElementById('rmCommentForm').reset();
  openModal('rmCommentOverlay');
}
function submitComment(ev){
  ev.preventDefault();
  if(submitComment.busy) return;
  var body = document.getElementById('cBody').value;
  submitComment.busy = true;
  var cmtTargetId = commentKeyTarget, cmtIdemKey = commentKey;
  var gen = state.gen;                       /* NO003-D-FIX2（P0-04-6） */
  api.comment(cmtTargetId, body, cmtIdemKey).then(function(res){
    if(gen !== state.gen) return;
    if(res && res.ok){
      toast('补充说明已提交（原始申请保留，历史追加）'+(res.duplicate?'（幂等重试）':''),'ok');
      if(cmtIdemKey === commentKey) commentKey = null;
      closeModal('rmCommentOverlay');
      if(state.currentDetailId === cmtTargetId) reopenDetail(cmtTargetId);
    } else rejectMsg((res&&res.error)||'提交失败','补充说明');
  }).catch(function(e){ if(gen === state.gen) handleApiErr(e); })
  .then(function(){ if(gen === state.gen) submitComment.busy = false; });
}

/* ----- 管理员操作 Modal（P1-03：目标状态相关字段 + 公告联动 + P0-03 公开摘要） ----- */
var adminTargetId = null, adminOp = null, adminRequest = null;
function openAdminModal(requestId, op, req){
  var s = state.user;
  if(!s || !s.is_admin){ toast('需要本模块审批权限（服务端白名单校验）','err'); return; }
  var sig = requestId+'|'+op;
  if(adminKeySig!==sig || !adminKey){ adminKey = genFormKey(); adminKeySig = sig; }
  adminTargetId = requestId; adminOp = op; adminRequest = req;
  var fields = document.getElementById('rmAdminFields');
  var titleMap = { accept:'受理（等待开发）', need_info:'要求补充', reject:'不受理', priority:'调整优先级',
    expected_date:'登记预计对应日期', transition:'修改处理状态', reopen:'重新开启', special_hold:'特殊保留设定',
    public_summary:'设置公开摘要', public_status:'设置公开状态' };
  document.getElementById('rmAdminTitle').textContent = '管理员操作｜'+titleMap[op];
  document.getElementById('admReason').value='';
  var html='';
  if(op==='priority'){
    html+='<label class="rm-field"><span class="rm-field-label">新优先级 <em>*</em></span><select id="admLevel" class="rm-select">'
      +'<option value="high">高</option><option value="normal" selected>中</option><option value="low">低</option></select></label>';
  } else if(op==='expected_date'){
    html+='<label class="rm-field"><span class="rm-field-label">预计对应日期 <em>*</em></span><input type="date" id="admDate" class="rm-input"></label>';
  } else if(op==='transition'){
    html+='<label class="rm-field"><span class="rm-field-label">目标状态 <em>*</em></span><select id="admTo" class="rm-select">';
    (ALLOWED_TRANSITIONS[req.status]||[]).forEach(function(t){ html+='<option value="'+t+'">'+escapeHtml(STATUS[t])+'</option>'; });
    html+='</select></label>';
    html+='<div id="admContextFields"></div>';
    html+='<div class="rm-form-note">受理（ACCEPTED）≠立即开发。上线（RELEASED）时可选同时发布公告（内容由管理员确认后发布）。</div>';
  } else if(op==='accept'){
    html+='<label class="rm-field"><span class="rm-field-label">预计对应日期（选填）</span><input type="date" id="admDate2" class="rm-input"></label>';
    html+='<label class="rm-field"><span class="rm-field-label">公开摘要（选填・200 字以内・其他用户可见）</span>'
      +'<textarea id="admPublicSummary" class="rm-input" rows="3" maxlength="200" placeholder="不包含客户名/案件号等敏感信息的概要说明">'+(req.public_summary?escapeHtml(req.public_summary):'')+'</textarea></label>';
  } else if(op==='reject'){
    html+='<div class="rm-form-note">不受理必须填写理由（受理负责人与申请人可见）。</div>';
  } else if(op==='public_summary'){
    html+='<label class="rm-field"><span class="rm-field-label">公开摘要（200 字以内・留空=清空）</span>'
      +'<textarea id="admPublicSummary" class="rm-input" rows="3" maxlength="200" placeholder="不包含客户名/案件号等敏感信息的概要说明">'+(req.public_summary?escapeHtml(req.public_summary):'')+'</textarea></label>';
  } else if(op==='public_status'){
    html+='<label class="rm-field"><span class="rm-field-label">公开状态 <em>*</em></span><select id="admPublicStatus" class="rm-select">';
    html+='<option value="">恢复默认（按业务状态派生）</option>';
    PUBLIC_STATUS.forEach(function(ps){ html+='<option value="'+ps+'"'+(req.public_status===ps?' selected':'')+'>'+ps+'</option>'; });
    html+='</select></label>';
  }
  fields.innerHTML = html;
  var sel = document.getElementById('admTo');
  if(sel) sel.addEventListener('change', function(){ renderAdminContextFields(sel.value, req); });
  if(sel) renderAdminContextFields(sel.value, req);
  openModal('rmAdminOverlay');
}
function renderAdminContextFields(target, req){
  var host = document.getElementById('admContextFields');
  if(!host) return;
  var html='';
  if(target==='DEVELOPING'){
    html+='<label class="rm-field"><span class="rm-field-label">开发结果（选填）</span><textarea id="admDevResult" class="rm-input" rows="3" maxlength="2000" placeholder="开发结果记录"></textarea></label>';
  } else if(target==='VERIFYING'){
    html+='<label class="rm-field"><span class="rm-field-label">现场验收结果（选填）</span><textarea id="admVerifyResult" class="rm-input" rows="3" maxlength="2000" placeholder="现场验收记录"></textarea></label>';
  } else if(target==='RELEASED'){
    html+='<label class="rm-field"><span class="rm-field-label">上线版本（选填）</span><input type="text" id="admReleaseVersion" class="rm-input" maxlength="40"></label>';
    html+='<label class="rm-field" style="flex-direction:row;align-items:center;gap:6px"><input type="checkbox" id="admPublishNote" style="width:auto"> <span class="rm-field-label" style="font-weight:400">同时发布到更新公告（提交后确认公告内容）</span></label>';
  } else if(target==='ACCEPTED'){
    html+='<label class="rm-field"><span class="rm-field-label">公开摘要（选填・200 字以内・其他用户可见）</span>'
      +'<textarea id="admContextPublicSummary" class="rm-input" rows="3" maxlength="200" placeholder="不包含客户名/案件号等敏感信息的概要说明">'+(req && req.public_summary?escapeHtml(req.public_summary):'')+'</textarea></label>';
  }
  host.innerHTML = html;
}
function submitAdmin(ev){
  ev.preventDefault();
  if(submitAdmin.busy) return;
  submitAdmin.busy = true;
  var payload = { reason:document.getElementById('admReason').value };
  if(adminOp==='priority') payload.level = document.getElementById('admLevel').value;
  if(adminOp==='expected_date') payload.date = document.getElementById('admDate').value;
  if(adminOp==='accept'){
    payload.expected_date = document.getElementById('admDate2').value;
    var pas = document.getElementById('admPublicSummary'); if(pas) payload.public_summary = pas.value;
  }
  if(adminOp==='public_summary'){
    var pss = document.getElementById('admPublicSummary'); payload.public_summary = pss ? pss.value : '';
  }
  if(adminOp==='public_status'){
    var pst = document.getElementById('admPublicStatus'); payload.public_status = pst ? pst.value : '';
  }
  if(adminOp==='special_hold') payload.on = !(adminRequest && (adminRequest.special_hold===true || adminRequest.special_hold==='TRUE'));
  /* NO006-FINAL R2：状态迁移携带乐观并发 expected_status（旧服务端会忽略该字段，保持兼容） */
  if(adminOp==='transition' || adminOp==='accept' || adminOp==='need_info' || adminOp==='reject' || adminOp==='reopen'){
    payload.expected_status = (adminRequest && adminRequest.status) ? String(adminRequest.status) : '';
  }
  var publishNote = false;
  if(adminOp==='transition'){
    var to = document.getElementById('admTo').value;
    payload.to = to;
    var dr = document.getElementById('admDevResult'); if(dr && to==='DEVELOPING') payload.dev_result = dr.value;
    var vr = document.getElementById('admVerifyResult'); if(vr && to==='VERIFYING') payload.verify_result = vr.value;
    var rv = document.getElementById('admReleaseVersion'); if(rv && to==='RELEASED') payload.release_version = rv.value;
    var pcs = document.getElementById('admContextPublicSummary'); if(pcs && to==='ACCEPTED') payload.public_summary = pcs.value;
    var pn = document.getElementById('admPublishNote'); if(pn && to==='RELEASED') publishNote = pn.checked;
  }
  /* NO003-D-FIX1（P0-03）：异步回调只使用调用瞬间捕获的值 ——
     不再依赖可能被切换详情改写的 adminTargetId / adminOp / adminRequest / adminKey。 */
  var targetId = adminTargetId, opKind = adminOp, idemKey = adminKey, reqSnap = adminRequest || {};
  var gen = state.gen;                       /* NO003-D-FIX2（P0-04-6）：会话代次 */
  api.admin(targetId, opKind, payload, idemKey).then(function(res){
    if(gen !== state.gen) return;            /* 旧身份：不关闭弹窗、不重开详情、不刷新列表 */
    if(res && res.ok){
      toast('操作完成'+(res.status?(' → '+STATUS[res.status]):'')+(res.duplicate?'（幂等重试）':''),'ok');
      if(idemKey === adminKey) adminKey = null;                 /* 仅清理本次使用的键 */
      closeModal('rmAdminOverlay');
      if(publishNote){
        openNoteModal({ tool:reqSnap.tool, version:payload.release_version||'', request_id:targetId,
          public_summary:reqSnap.public_summary||'' });
      } else if(res.row && state.allRows){
        /* NO006-FINAL R2 性能：用服务端返回行局部更新（行状态セル + 統計；詳細が開いていれば進捗のみ再読込） */
        updateStateRow(res.row);
        renderStats(state.allRows, state.allStats || computeStats(state.allRows));
        setBadges(state.allRows);
        if(getRowById(targetId)) paintRowStatusCell(targetId, getRowById(targetId));
        var detailOpen = (state.currentDetailId === targetId || state.inlineId === targetId);
        if(detailOpen) openDetail(targetId, getRowById(targetId) || res.row);
      } else {
        invalidateAll();
        var reopen = (state.currentDetailId === targetId);      /* 只重开「仍然打开的那个」 */
        refreshNow(true).then(function(){
          if(gen === state.gen && reopen && state.currentDetailId === targetId) reopenDetail(targetId);
        });
      }
    } else {
      var err = (res && res.error) || '操作失败';
      if(res && res.op_id){ err += '（op_id='+res.op_id+'；可向管理员提供此编号查询恢复）'; }
      rejectMsg(err, '操作');
    }
  }).catch(function(e){
    if(gen !== state.gen) return;
    if(e && e.opId){ toast('操作失败（op_id='+e.opId+'）：'+((e&&e.msg)||e.code),'err'); }
    else handleApiErr(e);
  }).then(function(){ if(gen === state.gen) submitAdmin.busy = false; });
}

/* ----- 更新公告（P1-04 + P0-04 幂等；P0-03 预填公开摘要） ----- */
function openNoteModal(prefill){
  var sel = document.getElementById('pTool');
  if(!sel.options.length){ TOOLS.forEach(function(x){ sel.add(new Option(x,x)); }); }
  document.getElementById('rmNoteForm').reset();
  if(!noteKey) noteKey = genFormKey();
  if(prefill){
    var ct = canonicalTool(prefill.tool);
    sel.value = ct || 'その他';
    if(prefill.version) document.getElementById('pVersion').value = prefill.version;
    if(prefill.request_id) document.getElementById('pReqId').value = prefill.request_id;
    if(prefill.public_summary) document.getElementById('pSummary').value = prefill.public_summary;
  }
  openModal('rmNoteOverlay');
}
function submitNote(ev){
  ev.preventDefault();
  if(submitNote.busy) return;
  submitNote.busy = true;
  var gen = state.gen;
  var data = { tool:document.getElementById('pTool').value, update_type:document.getElementById('pType').value,
    version:document.getElementById('pVersion').value, request_id:document.getElementById('pReqId').value,
    summary:document.getElementById('pSummary').value };
  api.publish(data, noteKey).then(function(res){
    if(gen !== state.gen) return;
    if(res && res.ok){
      toast('更新公告已发布'+(res.duplicate?'（幂等重试）':''),'ok');
      noteKey = null;
      invalidateNotes();
      /* P1-06-7：上线并同时发布公告时，需求列表也需刷新（状态已变） */
      invalidateAll();
      closeModal('rmNoteOverlay');
      refreshNow(true).then(function(){ if(gen === state.gen) switchTab('notes'); });
    } else rejectMsg((res&&res.error)||'发布失败','公告发布');
  }).catch(function(e){ handleApiErr(e); })
  .then(function(){ if(gen === state.gen) submitNote.busy = false; });
}

/* ----- Tabs（NO003-D P1-06：需求一览 / 我的申请 / 历史需求 / 更新公告 / 管理中心） ----- */
function switchTab(tab){
  if(tab==='admin' && (!state.user || !state.user.is_admin)){ toast('管理中心仅本模块审批白名单可用','err'); return; }
  state.tab = tab;
  Array.prototype.forEach.call(document.querySelectorAll('.rm-tab'), function(t){
    t.classList.toggle('is-active', t.getAttribute('data-tab')===tab);
  });
  var filtered = (tab==='list'||tab==='mine');
  document.getElementById('rmFilter').style.display = filtered ? '' : 'none';
  document.getElementById('rmNewRequestBtn').style.display = filtered ? '' : 'none';
  /* 切换页签即作废旧请求（迟到的旧页签响应不得覆盖新页签） */
  state.renderSeq++;
  return renderCurrent();
}

/* ----- 数据刷新（NO003-D P1-05-4） -----
   手动刷新 + 页面可见时每 60 秒自动刷新。
   约束：并发刷新合并为一次请求；详情展开中 / 表单编辑中不做自动刷新（不关详情、不覆盖输入）。 */
/* NO003-D-FIX2（P1-06-8）：管理中心设置被改动（未保存）→ 视为「正在编辑」 */
function adminSettingsDirty(){
  var a = document.getElementById('rmRetDone'), b = document.getElementById('rmRetRej');
  if(!a || !b || !state.adminSettings) return false;
  return String(a.value) !== String(state.adminSettings.retention_done_days)
      || String(b.value) !== String(state.adminSettings.retention_rejected_days);
}
function formBusy(){
  if(state.tab === 'admin' && adminSettingsDirty()) return true;   /* 不得覆盖正在编辑的设置 */
  var ids = ['nTitle', 'nProblem', 'nImprove'];
  for(var i = 0; i < ids.length; i++){
    var el = document.getElementById(ids[i]);
    if(el && String(el.value || '').trim()) return true;
  }
  var overlays = ['rmNewOverlay','rmAttachOverlay','rmCommentOverlay','rmAdminOverlay','rmNoteOverlay','rmDetailOverlay'];
  for(var j = 0; j < overlays.length; j++){
    var o = document.getElementById(overlays[j]);
    if(o && !o.hidden) return true;
  }
  return !!document.getElementById('rmInlineRow');
}
function markStale(){
  state.stale = true;
  var t = document.getElementById('rmModeText');
  if(t && state.backend === 'GAS') t.textContent = '已连接（数据可能已过期：刷新失败）';
}
function refreshNow(manual){
  if(state.loadPromise){                                    /* 并发合并：等它结束再走一次后置逻辑 */
    return state.loadPromise.then(function(){ return refreshNow(manual); },
      function(){ return refreshNow(manual); });            /* 失败也要继续，不要把错误吞掉 */
  }
  if(!manual && formBusy()) return Promise.resolve({ ok:true, skipped:'busy' });
  var openDetailId = state.inlineId || state.currentDetailId;
  return loadAll(true).then(function(res){
    if(!res || res.ok === false){ if(manual) handleResError((res && res.error) || ''); return res; }
    state.lastRefreshAt = Date.now();
    if(res.discarded){ return res; }                         /* 已被写入后刷新作废 */
    /* 响应回来时再次确认：若此刻正在编辑 / 详情展开 / 提交中 → 只更新数据，不重绘 DOM，
       避免关闭详情或覆盖未提交内容（P1-06-2/3）。 */
    if(formBusy()){
      if(manual) toast('数据已更新；当前有未完成操作，稍后自动反映到列表', 'ok');
      return res;
    }
    var keepDetail = openDetailId && (state.inlineId === openDetailId || state.currentDetailId === openDetailId);
    return Promise.resolve(renderCurrent()).then(function(){
      if(keepDetail && state.rowMap && state.rowMap[openDetailId]) reopenDetail(openDetailId);
      if(manual) toast('已刷新（' + rowsAll().length + ' 件）', 'ok');
      return res;
    });
  }).catch(function(e){
    if(apiErr(e) === 'SESSION') return { ok:false, discarded:true };
    markStale();
    /* NO003-D-FIX2（P1-06-4）：自动刷新同样必须处理错误 —— CONFIG_INVALID / 表结构失效要显示 STOP，
       否则后台每 60 秒静默失败，用户会以为仍是「已连接」。 */
    handleApiErr(e);
    return { ok:false, error:(e && (e.code || e.msg)) || 'ERROR' };
  });
}
function startAutoRefresh(){
  if(state.refreshTimer) clearInterval(state.refreshTimer);
  state.refreshTimer = setInterval(function(){
    if(document.visibilityState !== 'visible') return;       /* 后台标签不刷新 */
    if(state.backend !== 'GAS' || !state.token) return;
    refreshNow(false);
  }, 60000);
}

/* ----- DEMO 模拟身份选择器（仅 DEMO 模式；真实模式禁止显示 P0-01） ----- */
function renderDemoLogin(){
  var host = document.createElement('div');
  host.className='rm-demo-login';
  host.id='rmDemoLogin';
  var s = server.session();
  var html='<label for="rmDemoUser">DEMO 模拟身份</label><select id="rmDemoUser" class="rm-select">';
  (demoDb()||seedDb()).users.forEach(function(u){
    html+='<option value="'+escapeHtml(u.email)+'"'+(s&&s.email===u.email?' selected':'')+'>'+escapeHtml(u.name)+'（'+escapeHtml(u.dept)+'・'+escapeHtml(u.position)+(RM_DEMO_CONFIG.adminEmails.indexOf(u.email)>=0?'・白名单':'')+'）</option>';
  });
  html+='</select><span class="rm-demo-warn">⚠ 模拟身份数据仅用于本机流程验证；真实模式须由服务端 rmSession 验证身份。</span>';
  host.innerHTML=html;
  var anchor = document.getElementById('rmModeBanner');
  anchor.parentNode.insertBefore(host, anchor.nextSibling);
  host.querySelector('#rmDemoUser').addEventListener('change', function(){
    try{ server.loginDemo(this.value); location.reload(); }catch(e){ toast((e&&e.msg)||'切换失败','err'); }
  });
}

/* ----- GAS 真实模式登录面板（P0-01 v3：INDEPENDENT=验证码 / SHARED_SECRET=门户会话） ----- */
function setLoginMsg(msg){ var el=document.getElementById('rmLoginMsg'); if(el) el.textContent = msg || ''; }
function showLoginPanel(message){
  var overlay = document.getElementById('rmLoginOverlay');
  if(!overlay) return;
  setLoginMsg(message||'');
  overlay.hidden = false;
}
function hideLoginPanel(){ var o = document.getElementById('rmLoginOverlay'); if(o) o.hidden = true; }
function adaptLoginPanelToMode(mode){
  var codeRow = document.getElementById('glCodeRow');
  var hint = document.getElementById('glModeHint');
  var btn = document.getElementById('glSubmit');
  var indep = (mode==='INDEPENDENT');
  if(codeRow) codeRow.hidden = !indep;
  if(hint){
    hint.textContent = (mode==='SHARED_SECRET')
      ? '共享密钥模式：本模块不签发登录凭据。请先在 QC 门户完成登录，然后点击「重新检查」刷新本页——将复用门户会话。'
      : (indep ? '请输入模块账号邮箱，点击「发送验证码」，输入邮件中的 6 位验证码登录（10 分钟内有效・连续失败 5 次锁定 15 分钟）。'
               : '服务端鉴权模式未配置（fail-closed）：请联系管理员配置 RM_AUTH_MODE 与 RM_SECRET 后再使用。');
  }
  if(btn) btn.textContent = (mode==='SHARED_SECRET') ? '重新检查' : '登录';
  if(btn) btn.disabled = !(indep || mode==='SHARED_SECRET');
}
var codeCooldownTimer = null;
function startCodeCooldown(seconds){
  var btn = document.getElementById('glSendCode');
  if(!btn) return;
  var left = seconds;
  btn.disabled = true; btn.textContent = '重发 ('+left+'s)';
  if(codeCooldownTimer) clearInterval(codeCooldownTimer);
  codeCooldownTimer = setInterval(function(){
    left--;
    if(left<=0){ clearInterval(codeCooldownTimer); codeCooldownTimer=null; btn.disabled=false; btn.textContent='发送验证码'; }
    else btn.textContent = '重发 ('+left+'s)';
  }, 1000);
}
function sendLoginCode(){
  var email = document.getElementById('glEmail').value.trim();
  if(!email){ setLoginMsg('请输入邮箱'); return; }
  var btn = document.getElementById('glSendCode');
  if(btn){ btn.disabled = true; btn.textContent = '发送中…'; }
  gasAdapter.sendCode(email).then(function(res){
    if(res && res.ok){
      setLoginMsg((res.message||'验证码已发送')+'。请查收邮件。');
      startCodeCooldown(30);
    } else {
      var m = { LOGIN_DISABLED:'共享密钥模式下本模块不发送验证码，请登录门户后刷新。',
        RATE_LIMITED:'发送过于频繁，请稍后再试（30 秒冷却 / 15 分钟内最多 5 次）。',
        LOGIN_LOCKED:'失败次数过多，已临时锁定 15 分钟。',
        LOGIN_FAILED:'该邮箱不可用（未登记或不合法）。',
        LOGIN_MAIL_FAILED:'验证码邮件发送失败，请稍后重试或联系管理员。',
        AUTH_NOT_CONFIGURED:'服务端鉴权未配置（fail-closed）。',
        SECRET_INVALID:'服务端密钥无效（fail-closed）。' }[res && res.error] || (res && res.error) || '发送失败';
      setLoginMsg(m);
      if(btn){ btn.disabled=false; btn.textContent='发送验证码'; }
    }
  }).catch(function(e){
    setLoginMsg('GAS 不可达：' + ((e&&e.msg)||e.code||'网络错误'));
    if(btn){ btn.disabled=false; btn.textContent='发送验证码'; }
  });
}
function submitGasLogin(ev){
  ev.preventDefault();
  if(state.authMode==='SHARED_SECRET'){ location.reload(); return; }
  var email = document.getElementById('glEmail').value.trim();
  var code = document.getElementById('glCode').value.trim();
  if(!email || !/^\d{6}$/.test(code)){ setLoginMsg('请输入邮箱与 6 位验证码'); return; }
  var btn = document.getElementById('glSubmit');
  btn.disabled = true;
  gasAdapter.login(email, code).then(function(res){
    if(res && res.ok && res.token){
      localStorage.setItem('rm_session', JSON.stringify({token:res.token, user:res.user}));
      location.reload();
    } else {
      var m = { LOGIN_FAILED:'邮箱或验证码错误（或已过期）', LOGIN_LOCKED:'失败次数过多，已临时锁定 15 分钟',
        LOGIN_DISABLED:'共享密钥模式下本模块不接受验证码登录，请登录门户后刷新',
        RATE_LIMITED:'操作过于频繁，请稍后再试',
        AUTH_NOT_CONFIGURED:'服务端鉴权未配置（fail-closed）', SECRET_INVALID:'服务端密钥无效（fail-closed）' }[res && res.error] || (res && res.error) || '登录失败';
      setLoginMsg(m);
    }
  }).catch(function(e){
    setLoginMsg('GAS 不可达：' + ((e&&e.msg)||e.code||'网络错误'));
  }).then(function(){ btn.disabled = false; });
}

/* ==================== init ==================== */

RM.init = function(authUser, authModuleLoaded){
  state.backend = gasUrl() ? 'GAS' : 'DEMO';

  var banner = document.getElementById('rmModeBanner');
  if(state.backend==='GAS'){
    banner.classList.add('is-gas');
    document.getElementById('rmModeTag').textContent='GAS';
    /* NO003-D（6.6）：连接状态必须反映真实进度 —— 初始为「连接中」，首次数据到手才显示「已连接」 */
    document.getElementById('rmModeText').textContent = '连接中…';
    banner.title = 'GAS 真实模式：身份由服务端 rmInit 验证并返回，数据经独立 GAS 与独立 Spreadsheet。';
    /* FIX2（§9）：会话用户区 + 登出（服务端吊销） */
    var act = document.querySelector('.rm-toolbar-actions');
    if(act && !document.getElementById('rmLogoutBtn')){
      var lb = document.createElement('button');
      lb.type='button'; lb.className='rm-btn rm-btn-ghost'; lb.id='rmLogoutBtn';
      lb.textContent='登出';
      lb.title = '当前会话：' + ((authUser&&authUser.email)||'—');
      lb.style.marginRight='8px';
      lb.addEventListener('click', function(){
        guardButton(lb, function(){
          return api.logout().then(function(res){
            if(res && res.ok !== false){ toast((res && res.note) || '会话已退出，刷新中','ok'); setTimeout(function(){ location.reload(); }, 600); }
            else toast((res&&res.error)||'登出失败','err');
          }).catch(function(e){ toast((e&&(e.msg||e.code))||'登出失败','err'); });
        });
      });
      act.insertBefore(lb, act.firstChild);
    }
    /* NO003-D（P1-05-4）：手动刷新入口 */
    if(act && !document.getElementById('rmRefreshBtn')){
      var rb = document.createElement('button');
      rb.type='button'; rb.className='rm-btn rm-btn-ghost'; rb.id='rmRefreshBtn';
      rb.textContent='刷新'; rb.style.marginRight='8px';
      rb.title = '重新读取服务端数据（页面可见时每 60 秒自动刷新；详情展开中/编辑中不自动刷新）';
      rb.addEventListener('click', function(){
        guardButton(rb, function(){ return refreshNow(true); });
      });
      act.insertBefore(rb, act.firstChild);
    }
    startAutoRefresh();
    bindSessionWatchers();          /* NO003-D-FIX1：storage / 可见性 / 聚焦 → 会话复检 */
    initGasMode(authUser);
  } else {
    document.getElementById('rmModeText').textContent = '模拟数据';
    banner.title = '模拟数据模式：所有数据仅存于本机浏览器 localStorage，不连接 GAS / Sheet / Box / Teams。';
    initDemoMode(authUser);
  }
  bindCommonEvents();
};

function initDemoMode(authUser){
  /* DEMO：无真实登录也可本地预览（模拟身份选择器常驻）
     P0-01 禁止将真实登录用户同步进 DEMO 库——仅当其邮箱恰为 DEMO 种子用户时才可选用 */
  if(authUser && authUser.email){
    var d = demoDb()||seedDb();
    var exists = d.users.some(function(u){return u.email===authUser.email;});
    if(exists && !server.session()){
      try{ server.loginDemo(authUser.email); }catch(e){}
    }
  }
  renderDemoLogin();
  state.user = server.session();
  setAdminVisibility(!!(state.user && state.user.is_admin));
  state.tab='list';
  fillFilterOptions();
  syncFilterState();
  switchTab('list');
}

/* 配置诊断（匿名 rmConfigCheck 的结果）→ STOP 横幅；返回 true = 存在阻断项 */
function applyConfigDiagnostics(cfg){
  if(!cfg || !cfg.ok) return false;
  if(cfg.auth_mode === 'SHARED_SECRET'){
    /* NO006-FINAL 方案B：身份由原QC认证服务 verifySession 校验；不检查本地 RM_SECRET/users 表白名单 */
    if(cfg.gate_ok === false){ setGasError('配置错误：服务端门禁未通过（' + (cfg.gate_reason || 'CONFIG_INVALID') + '）。'); return true; }
    if(cfg.sheets_headers_ok === false){ setGasError('配置错误：业务表表头异常（'+((cfg.sheet_issues||[]).join(' / '))+'），服务端已拒绝业务读写（CONFIG_INVALID:schema）。'); return true; }
    if(cfg.assignee_configured === false){ setGasError('配置错误：默认受理负责人未配置（CONFIG_INVALID:assignee_not_configured）。'); return true; }
    return false;
  }
  if(cfg.secret_valid === false){ setGasError('服务端密钥无效（fail-closed）：请配置 16–256 位可打印 ASCII 密钥。'); return true; }
  if(cfg.sheet_same_as_users){ setGasError('配置错误：RM_SHEET_ID 与 RM_USERS_SHEET_ID 指向同一表格，已停止（防误写生产 users 表；服务端已拒绝所有业务读写）。'); return true; }
  if(cfg.users_sheet_ok === false){ setGasError('配置错误：users 表不可用（缺失/无有效用户行），服务端已拒绝业务读写（CONFIG_INVALID:users_sheet_invalid）。'); return true; }
  if(cfg.sheets_headers_ok === false){ setGasError('配置错误：业务表表头异常（'+((cfg.sheet_issues||[]).join(' / '))+'），服务端已拒绝业务读写（CONFIG_INVALID:schema）。'); return true; }
  if(cfg.admin_emails_count === 0){ setGasError('配置错误：RM_ADMIN_EMAILS 未配置审批管理员（CONFIG_INVALID:admin_emails_missing），服务端已停止业务写入。'); return true; }
  if(cfg.admins_exist === false){ setGasError('配置错误：审批管理员白名单含 users 表不存在的邮箱（CONFIG_INVALID:admin_not_in_users），服务端已停止业务写入。'); return true; }
  if(cfg.assignee_configured === false){ setGasError('配置错误：RM_DEFAULT_ASSIGNEE_EMAIL 未配置（CONFIG_INVALID:assignee_not_configured），服务端已停止业务写入。'); return true; }
  if(cfg.assignee_exists === false){ setGasError('配置错误：默认受理负责人不在 users 表（CONFIG_INVALID:assignee_not_in_users），服务端已停止业务写入。'); return true; }
  return false;
}
/* rmInit 抛出的 CONFIG_INVALID:<reason> → 可读横幅 */
function applyGateError(code){
  var reason = String(code || '').replace('CONFIG_INVALID:', '');
  var map = {
    users_sheet_invalid:'users 表不可用（缺失/无有效用户行/表头不符）',
    sheet_same_as_users:'业务表与 users 表指向同一表格',
    admin_emails_missing:'RM_ADMIN_EMAILS 未配置',
    admin_not_in_users:'管理员白名单含 users 表不存在的邮箱',
    assignee_not_configured:'RM_DEFAULT_ASSIGNEE_EMAIL 未配置',
    assignee_not_in_users:'默认受理负责人不在 users 表',
    sheet_id_missing:'RM_SHEET_ID 未配置',
    users_sheet_id_missing:'RM_USERS_SHEET_ID 未配置'
  };
  var label = map[reason] || reason;
  if(reason.indexOf('schema:') === 0){
    label = '业务表表头异常（' + reason.replace('schema:', '') + '）';
  }
  setGasError('配置错误：' + label + '。服务端已拒绝业务读写（' + code + '）。');
}
function initGasMode(authUser){
  /* NO003-D（P1-05）：首次加载只发 1 次请求（rmInit = user + config + rows + stats）。
     旧实现：rmConfigCheck → rmSession → readFilter(renderList) → switchTab(renderList)
     = 3 次往返，其中列表被请求 2 次。 */
  function fallback(){
    return gasAdapter.configCheck().then(function(cfg){
      var mode = (cfg && cfg.auth_mode) || '';
      state.authMode = mode;
      state.cfg = cfg || null;
      adaptLoginPanelToMode(mode);
      if(applyConfigDiagnostics(cfg)) return;
      if(mode==='SHARED_SECRET') showLoginPanel('共享密钥模式：请先在 QC 门户完成登录，然后点击「重新检查」复用门户会话。');
      else if(mode==='INDEPENDENT') showLoginPanel('请使用模块账号登录（邮箱验证码）。');
      else showLoginPanel('服务端鉴权模式未配置（fail-closed）。');
    }).catch(function(e){
      if(apiErr(e)==='NETWORK'){ setGasError('GAS 不可达（网络错误）：已停止真实读写，未回落 DEMO。请检查 GAS URL 与网络。'); }
      else { setGasError('GAS 配置检查失败：'+((e&&e.code)||'')); }
    });
  }
  var cands = tokenCandidates();
  if(!cands.length) return fallback();
  var genAtStart = state.gen;             /* NO003-D-FIX2：初始化所属代次 */
  function tryAt(i){
    if(i >= cands.length) return fallback();
    var c = cands[i];
    return gasAdapter.init(c.token).then(function(res){
      /* 首次 rmInit 尚未返回时门户已退出/切换账号 → 旧响应绝不能恢复身份 */
      if(genAtStart !== state.gen){ return { skipped:'stale_gen' }; }
      if(sessionDrift()){ hardReset('门户会话在初始化期间已变更'); return { skipped:'drift' }; }
      /* NO003-D-FIX2（P0-04-1）：首次 rmInit 尚未建立 state.token 时 sessionDrift() 恒为 false，
         因此必须再比一次「本次请求用的 token 是否仍是当前门户会话」——
         否则「初始化期间换了账号」会用旧身份的响应把身份恢复回来。 */
      if(res && res.ok && res.user && res.auth_mode === 'SHARED_SECRET'){
        var curTok = currentPortalToken();
        if(!curTok || curTok !== c.token){
          hardReset('门户会话在初始化期间已变更（账号已切换或已登出）');
          return { skipped:'drift_init' };
        }
      }
      if(res && res.ok && res.user){
        /* NO003-D-FIX2（P0-02-5）：SHARED_SECRET 下面向门户的会话**只能**来自 qc_session。
           残留的模块会话（rm_session，INDEPENDENT 时代遗留）不得被当作门户会话使用。 */
        if(res.auth_mode === 'SHARED_SECRET' && c.source !== 'qc_session'){ return tryAt(i+1); }
        state.gen++;                      /* 新身份确立：此前所有在途响应作废 */
        state.token = c.token;
        sessionProofAt = Date.now();
        state.user = res.user;              /* is_admin 来自服务端白名单判定 */
        state.authMode = res.auth_mode || '';
        state.cfg = res.config || null;
        state.allRows = res.rows || [];
        state.allStats = res.stats || null;
        state.loadedAt = Date.now();
        setAdminVisibility(!!state.user.is_admin);
        adaptLoginPanelToMode(state.authMode);
        hideLoginPanel();
        fillFilterOptions();                /* 服务端配置到手后才填筛选项（避免先填后改） */
        syncFilterState();
        return switchTab('list');
      }
      var err = (res && res.error) || 'UNAUTHORIZED';
      if(err==='AUTH_UNAVAILABLE'){ setGasError('认证服务暂不可用（fail-closed）：未授权任何业务数据访问，请稍后重试。'); return; }
      if(err==='AUTH_NOT_CONFIGURED'){ setGasError('服务端鉴权未配置（fail-closed）：请在 GAS Script Properties 配置 RM_AUTH_MODE / RM_SECRET。'); return; }
      if(err==='SECRET_INVALID'){ setGasError('服务端密钥无效（fail-closed）。'); return; }
      if(String(err).indexOf('CONFIG_INVALID') === 0){ applyGateError(err); return; }
      /* token 来源不适用于当前模式（例如 INDEPENDENT 模式下的 qc_session）→ 换下一个来源 */
      return tryAt(i+1);
    }, function(e){
      /* 代次失效 / 来源变化：已被 hardReset 处理，不再换 token 重试 */
      if(apiErr(e)==='SESSION'){ return { skipped:'session_changed' }; }
      if(apiErr(e)==='NETWORK'){ setGasError('GAS 不可达（网络错误）：已停止真实读写，未回落 DEMO。请检查 GAS URL 与网络。'); return; }
      return tryAt(i+1);
    });
  }
  return tryAt(0);
}

function bindCommonEvents(){
  Array.prototype.forEach.call(document.querySelectorAll('.rm-tab'), function(t){
    t.addEventListener('click', function(){ switchTab(t.getAttribute('data-tab')); });
  });
  document.getElementById('rmNewRequestBtn').addEventListener('click', openNewModal);
  document.getElementById('rmNewForm').addEventListener('submit', submitNew);
  document.getElementById('rmAttachForm').addEventListener('submit', submitAttach);
  document.getElementById('rmCommentForm').addEventListener('submit', submitComment);
  document.getElementById('rmAdminForm').addEventListener('submit', submitAdmin);
  var stForm = document.getElementById('rmStatusForm');
  if(stForm) stForm.addEventListener('submit', confirmRowStatusModal);
  document.getElementById('rmNoteForm').addEventListener('submit', submitNote);
  var loginForm = document.getElementById('rmLoginForm');
  if(loginForm) loginForm.addEventListener('submit', submitGasLogin);
  var sendBtn = document.getElementById('glSendCode');
  if(sendBtn) sendBtn.addEventListener('click', sendLoginCode);
  Array.prototype.forEach.call(document.querySelectorAll('[data-close]'), function(b){
    b.addEventListener('click', function(){ closeModal(b.getAttribute('data-close')); });
  });
  Array.prototype.forEach.call(document.querySelectorAll('.rm-overlay'), function(o){
    o.addEventListener('click', function(ev){ if(ev.target===o) closeModal(o.id); });
  });
  document.addEventListener('keydown', function(ev){ if(ev.key==='Escape'){ document.querySelectorAll('.rm-overlay').forEach(function(o){ if(!o.hidden) closeModal(o.id); }); } });
  ['fDept','fTool','fType','fStatus'].forEach(function(id){
    document.getElementById(id).addEventListener('change', readFilter);
  });
  var inclChk = document.getElementById('fIncludeClosed');
  if(inclChk) inclChk.addEventListener('change', readFilter);
  /* NO003-C v4：课室 / 申请类型 变动 → 工具清单联动 */
  ['nDept','nType'].forEach(function(id){
    var el = document.getElementById(id);
    if(el) el.addEventListener('change', refreshToolOptions);
  });
  var kwT;
  document.getElementById('fKeyword').addEventListener('input', function(){ clearTimeout(kwT); kwT=setTimeout(readFilter,200); });
  document.getElementById('fReset').addEventListener('click', resetFilters);
  /* 课室筛选 → 工具清单联动 */
  document.getElementById('fDept').addEventListener('change', function(){ syncToolFilter(); readFilter(); });
  /* 统计卡片点击筛选 */
  bindStatClicks();
  /* 空状态快捷入口 */
  var eReset = document.getElementById('rmEmptyReset');
  if(eReset) eReset.addEventListener('click', resetFilters);
  var eNew = document.getElementById('rmEmptyNew');
  if(eNew) eNew.addEventListener('click', function(){ openNewModal(); });
}

function fillFilterOptions(){
  var fD = document.getElementById('fDept'), fS = document.getElementById('fStatus'),
      fTy = document.getElementById('fType');
  var cfg = state.cfg || {};
  var filled = false;
  for(var i = 0; i < fS.options.length; i++){ if(fS.options[i].value === 'PENDING'){ filled = true; break; } }
  if(filled) return;   /* 已填充（各 select 均自带占位 option，不能以 length 判据） */
  (cfg.depts || DEPTS).forEach(function(x){ fD.add(new Option(x,x)); });
  (cfg.req_types || REQ_TYPES).forEach(function(x){ fTy.add(new Option(x,x)); });
  Object.keys(STATUS).forEach(function(k){ fS.add(new Option(STATUS[k],k)); });
  syncToolFilter();
}
/* NO003-C v4：工具筛选随课室联动（选了课室只列该课室的工具） */
function syncToolFilter(){
  var fD = document.getElementById('fDept'), fT = document.getElementById('fTool');
  if(!fD || !fT) return;
  var dept = fD.value;
  var list = dept ? toolsFor(dept, '') : (function(){
    var map = (state.cfg && state.cfg.tools_by_dept) || TOOL_DEPT;
    var all = [];
    Object.keys(map).forEach(function(k){ map[k].forEach(function(t){ if(all.indexOf(t) < 0) all.push(t); }); });
    return all;
  })();
  var prev = fT.value;
  fT.innerHTML = '';
  fT.add(new Option(dept ? ('全部工具') : '全部', ''));
  list.forEach(function(x){ fT.add(new Option(x,x)); });
  fT.value = (list.indexOf(prev) >= 0) ? prev : '';
}
function syncFilterState(){
  var incl = document.getElementById('fIncludeClosed');
  state.filter = { dept:document.getElementById('fDept').value, tool:document.getElementById('fTool').value,
    type:document.getElementById('fType').value, status:document.getElementById('fStatus').value,
    keyword:document.getElementById('fKeyword').value, includeClosed: !!(incl && incl.checked) };
  /* 「本月完了」只在状态=完了时成立；切换其它状态自动失效 */
  if(state.filter.status !== 'DONE') state.monthDone = false;
  syncResetState();
}
function readFilter(){
  syncFilterState();
  if(state.tab==='list'||state.tab==='mine') renderList();   /* 纯本地过滤，不发请求 */
}
function resetFilters(){
  ['fDept','fTool','fType','fStatus'].forEach(function(id){
    var el = document.getElementById(id); if(el) el.value = '';
  });
  var kw = document.getElementById('fKeyword'); if(kw) kw.value = '';
  var incl = document.getElementById('fIncludeClosed'); if(incl) incl.checked = false;
  state.monthDone = false;
  state.bucket = '';
  syncToolFilter();
  readFilter();
}

/* ==================== 导出 ==================== */

global.RM = RM;
RM.server = server;          /* NO001 回归测试兼容入口（DEMO 服务层） */
RM.api = api;
RM.state = state;
RM.gasAdapter = gasAdapter;
RM.validateBoxUrl = validateBoxUrl;
RM.computeStats = computeStats;
RM.jstMonthOf = jstMonthOf;
RM.publicStatusOf = publicStatusOf;
RM.canonicalTool = canonicalTool;
RM.TOOLS = TOOLS;
RM.TOOL_ALIAS = TOOL_ALIAS;
RM.PUBLIC_STATUS = PUBLIC_STATUS;
RM.PUBLIC_STATUS_MAP = PUBLIC_STATUS_MAP;
RM.OPEN_STATUSES = OPEN_STATUSES;
RM.STATUS = STATUS;
/* 诊断/测试入口（前端代码本身已是公开的，这里不含任何凭据）。
   用于：会话生命周期专项、缓存一致性专项、PREVIEW 联调排障。 */
RM.__test = {
  refreshNow: refreshNow, loadAll: loadAll, renderNotes: renderNotes,
  switchTab: switchTab, hardReset: hardReset, revokeAdminSurfaces: revokeAdminSurfaces,
  invalidateNotes: invalidateNotes, invalidateAll: invalidateAll, formBusy: formBusy,
  adminSettingsDirty: adminSettingsDirty, scheduleSessionProbe: scheduleSessionProbe,
  sessionDrift: sessionDrift, clearActionTargets: clearActionTargets
};
})(typeof window!=='undefined'?window:this);