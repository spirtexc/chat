import { useCallback, useSyncExternalStore } from 'react';

// Interface text of the chat pages. The administrator console and messages
// written by the server are not translated. The choice is kept per browser.
const KEY = 'chat_language_v1';
export const LANGUAGES = { en: 'English', 'zh-Hant': '繁體中文', 'zh-Hans': '简体中文' };
const ORDER = Object.keys(LANGUAGES);

// [English, Traditional Chinese, Simplified Chinese]
export const TEXT = {
  loading: ['Loading...', '載入中…', '加载中…'],
  agentNotice: ['Messages to @agent (with recent messages and images of that chat) and private chats read by the administrator’s assistant are sent to NVIDIA and recorded. Web searches go to a search provider, on sites the administrator approved. @agent keeps notes of what you say to it.',
    '傳給 @agent 的訊息（連同該聊天的近期訊息和圖片），以及管理員助理讀取的私訊，會傳送到 NVIDIA 並被記錄。只能連到管理員批准的網站；網路搜尋會傳給搜尋服務商。@agent 會記下您對它說的話。',
    '发给 @agent 的消息（连同该聊天的近期消息和图片），以及管理员助理读取的私聊，会发送到 NVIDIA 并被记录。只能连到管理员批准的网站；联网搜索会发给搜索服务商。@agent 会记下您对它说的话。'],
  retry: ['Retry', '重試', '重试'],
  sessionUnverified: ['Unable to verify your session. Check your connection and retry.', '無法驗證登入狀態，請檢查網路後重試。', '无法验证登录状态，请检查网络后重试。'],
  logout: ['Logout', '登出', '退出登录'],
  editProfile: ['Edit profile', '編輯個人資料', '编辑资料'],
  toggleSidebar: ['Toggle Sidebar', '切換側欄', '切换侧栏'],
  public: ['Public', '公開', '公开'],
  publicChat: ['Public Chat', '公開聊天室', '公共聊天室'],
  groups: ['Groups', '群組', '群组'],
  noGroups: ['No groups', '沒有群組', '没有群组'],
  requests: ['Message requests', '訊息請求', '消息请求'],
  noRequests: ['No requests', '沒有請求', '没有请求'],
  fileRequest: ['File request', '檔案請求', '文件请求'],
  accept: ['Accept', '接受', '接受'],
  decline: ['Decline', '拒絕', '拒绝'],
  private: ['Private', '私訊', '私聊'],
  noChats: ['No chats', '沒有聊天', '没有聊天'],
  groupNamePrompt: ['Enter Group Name:', '輸入群組名稱：', '输入群组名称：'],
  chatWithPrompt: ['Enter Username or User ID to chat with:', '輸入要聊天的使用者名稱或 #ID：', '输入要聊天的用户名或 #ID：'],
  addMemberPrompt: ['Enter Username or User ID to add:', '輸入要加入的使用者名稱或 #ID：', '输入要添加的用户名或 #ID：'],
  memberAdded: ['Member added!', '已加入成員！', '已添加成员！'],
  memberFailed: ['Failed to add member (maybe already exists?)', '無法加入成員（可能已在群組中）', '无法添加成员（可能已在群组中）'],
  memberError: ['Error adding member: {error}', '加入成員失敗：{error}', '添加成员失败：{error}'],
  membersList: ['Group Members ({count}):', '群組成員（{count}）：', '群组成员（{count}）：'],
  membersError: ['Error fetching members: {error}', '讀取成員失敗：{error}', '读取成员失败：{error}'],
  unknownUser: ['Unknown User', '未知使用者', '未知用户'],
  privateError: ['Error starting private chat: {error}', '無法開始私訊：{error}', '无法开始私聊：{error}'],
  identifierRequired: ['Please enter a username or #ID', '請輸入使用者名稱或 #ID', '请输入用户名或 #ID'],
  selectChat: ['Select a chat to start messaging', '選擇聊天以開始傳訊', '选择聊天开始发消息'],
  members: ['Members', '成員', '成员'],
  viewMembers: ['View Members', '查看成員', '查看成员'],
  add: ['Add', '加入', '添加'],
  addMember: ['Add Member', '加入成員', '添加成员'],
  typeGroup: ['group', '群組', '群组'],
  typePrivate: ['private', '私訊', '私聊'],
  typePublic: ['public', '公開', '公开'],
  uploading: ['Uploading {name}...', '正在上傳 {name}…', '正在上传 {name}…'],
  uploadFailed: ['Upload failed: {error}', '上傳失敗：{error}', '上传失败：{error}'],
  attach: ['Attach File', '附加檔案', '添加附件'],
  messagePlaceholder: ['Type a message...', '輸入訊息…', '输入消息…'],
  chatDisabled: ['Chat disabled', '暫時無法輸入', '暂时无法输入'],
  send: ['Send', '傳送', '发送'],
  download: ['Download', '下載', '下载'],
  unknownFile: ['Unknown File', '未知檔案', '未知文件'],
  openOriginal: ['Open original ↗', '開啟原連結 ↗', '打开原链接 ↗'],
  notSent: ['Message not sent', '訊息未發送', '消息未发送'],
  notAccepted: ['Message not sent: your message request has not been accepted', '訊息未發送：用戶未接受好友請求', '消息未发送：对方未接受好友请求'],
  fileNotSent: ['File not sent', '檔案未發送', '文件未发送'],
  savedMessages: ['Saved messages', '收藏', '收藏'],
  mediaLoading: ['Loading…', '載入中…', '加载中…'],
  previewFailed: ['Could not load preview', '無法載入預覽', '无法加载预览'],
  cannotShow: ['This browser cannot show this file; use Download', '此瀏覽器無法顯示這個檔案，請下載', '此浏览器无法显示该文件，请下载'],
  cannotPlay: ['This browser cannot play this file; use Download', '此瀏覽器無法播放這個檔案，請下載', '此浏览器无法播放该文件，请下载'],
  retryMedia: ['Retry preview', '重新載入', '重新加载'],
  welcome: ['Welcome Back', '歡迎回來', '欢迎回来'],
  loginSubtitle: ['Enter your credentials to access the chat', '登入以使用聊天室', '登录以使用聊天室'],
  username: ['Username', '使用者名稱', '用户名'],
  usernameHint: ['Enter username', '輸入使用者名稱', '输入用户名'],
  inviteLabel: ['Invitation code (new accounts)', '邀請碼（新帳號）', '邀请码（新账号）'],
  inviteHint: ['Required to register', '註冊時必填', '注册时必填'],
  password: ['Password', '密碼', '密码'],
  passwordHint: ['Enter password', '輸入密碼', '输入密码'],
  enterChat: ['Enter Chat', '進入聊天', '进入聊天'],
  inviteOnly: ['New accounts require a one-use invitation code.', '新帳號需要一次性邀請碼。', '新账号需要一次性邀请码。'],
  invite: ['Invite', '邀請', '邀请'],
  inviteTitle: ['Invitation code', '邀請碼', '邀请码'],
  unused: ['Unused', '未使用', '未使用'],
  used: ['Used', '已使用', '已使用'],
  expired: ['Expired', '已過期', '已过期'],
  revoked: ['Revoked', '已撤銷', '已撤销'],
  expires: ['Expires: {time}', '到期：{time}', '到期：{time}'],
  copy: ['Copy', '複製', '复制'],
  copied: ['Copied', '已複製', '已复制'],
  copyFailed: ['Could not copy. The code is selected; copy it manually.', '無法複製。邀請碼已選取，請手動複製。', '无法复制。邀请码已选中，请手动复制。'],
  statusStale: ['Status could not be refreshed.', '無法更新狀態', '无法更新状态'],
  close: ['Close', '關閉', '关闭'],
  language: ['Interface language', '介面語言', '界面语言'],
  nickname: ['Display nickname', '顯示暱稱', '显示昵称'],
  nicknameHint: ['Others see it next to your @username. Leave empty to remove it.', '其他人會看到暱稱和你的 @使用者名稱。留空即清除。', '其他人会看到昵称和你的 @用户名。留空即清除。'],
  avatar: ['Avatar', '頭像', '头像'],
  chooseImage: ['Choose image', '選擇圖片', '选择图片'],
  removeAvatar: ['Remove', '移除', '移除'],
  avatarHint: ['PNG, JPEG, GIF or WebP. Large pictures and GIFs are shrunk automatically.', 'PNG、JPEG、GIF 或 WebP。大圖片和 GIF 會自動壓縮。', 'PNG、JPEG、GIF 或 WebP。大图片和 GIF 会自动压缩。'],
  avatarWorking: ['Processing image…', '正在處理圖片…', '正在处理图片…'],
  avatarStill: ['This browser could not keep the animation, so only the first frame was saved.', '此瀏覽器無法保留動畫，只儲存了第一格畫面。', '此浏览器无法保留动画，只保存了第一帧。'],
  avatarUnreadable: ['This image could not be used', '無法使用這張圖片', '无法使用这张图片'],
  save: ['Save', '儲存', '保存'],
  saved: ['Saved', '已儲存', '已保存'],
  changeUsername: ['Change username', '修改使用者名稱', '修改用户名'],
  usernameRules: ['3–32 letters, digits, _ . -. You will sign in with the new name (also for SFTP).', '3–32 個英數字、_ . -。之後用新名稱登入（SFTP 也是）。', '3–32 个英数字、_ . -。之后用新名称登录（SFTP 也是）。'],
  newUsername: ['New username', '新使用者名稱', '新用户名'],
  currentPassword: ['Current password', '目前密碼', '当前密码'],
  changePassword: ['Change password', '修改密碼', '修改密码'],
  newPassword: ['New password (8–128 characters)', '新密碼（8–128 個字元）', '新密码（8–128 个字符）'],
  confirmPassword: ['Repeat new password', '再次輸入新密碼', '再次输入新密码'],
  passwordMismatch: ['The new passwords do not match', '兩次輸入的新密碼不一致', '两次输入的新密码不一致'],
  passwordChanged: ['Password changed. Your other sessions were signed out.', '密碼已修改，其他登入已登出。', '密码已修改，其他登录已退出。'],
  sftpTitle: ['SFTP file access', 'SFTP 檔案存取', 'SFTP 文件访问'],
  sftpHint: ['A private file space you reach with an SFTP program. The administrator approves it and sets the size.', '用 SFTP 軟體存取的個人檔案空間，需由管理員核准並設定容量。', '用 SFTP 软件访问的个人文件空间，需由管理员批准并设置容量。'],
  sftpRequest: ['Request SFTP access', '申請 SFTP 權限', '申请 SFTP 权限'],
  sftpRequestAgain: ['Request again', '重新申請', '重新申请'],
  sftpPending: ['Request sent. Waiting for the administrator.', '已送出申請，等待管理員處理。', '已提交申请，等待管理员处理。'],
  sftpDeclined: ['Your request was declined.', '你的申請未通過。', '你的申请未通过。'],
  sftpApproved: ['SFTP access is approved.', 'SFTP 權限已核准。', 'SFTP 权限已批准。'],
  sftpTotal: ['Total: {size}', '總容量：{size}', '总容量：{size}'],
  sftpUsed: ['Used: {size}', '已使用：{size}', '已使用：{size}'],
  sftpRemaining: ['Remaining: {size}', '剩餘：{size}', '剩余：{size}'],
  sftpUsageUnknown: ['Used and remaining space are not available right now.', '目前無法取得已用與剩餘容量。', '目前无法获取已用和剩余容量。'],
  sftpNotEnabled: ['The SFTP service is not enabled yet.', 'SFTP 服務尚未啟用。', 'SFTP 服务尚未启用。'],
  sftpRefresh: ['Refresh', '重新整理', '刷新'],
  deleteAccount: ['Delete account', '刪除帳號', '删除账号'],
  deleteWarning: ['This deletes your account. You are signed out everywhere and removed from your groups.', '這會刪除你的帳號。所有裝置都會登出，並退出所有群組。', '这会删除你的账号。所有设备都会退出登录，并退出所有群组。'],
  typeUsername: ['Type your username “{name}” to confirm', '輸入你的使用者名稱「{name}」以確認', '输入你的用户名“{name}”以确认'],
  deleteConfirm: ['Delete my account', '確認刪除我的帳號', '确认删除我的账号'],
  deleteFailed: ['Account deletion failed', '刪除帳號失敗', '删除账号失败'],
};

export function translate(language, key, values) {
  const entry = TEXT[key];
  if (!entry) return key;
  const text = entry[Math.max(0, ORDER.indexOf(language))];
  return values ? text.replace(/\{(\w+)\}/g, (match, name) => values[name] ?? match) : text;
}

export function preferredLanguage(saved, browser = '') {
  if (Object.hasOwn(LANGUAGES, saved)) return saved;
  if (!/^zh\b/i.test(browser)) return 'en';
  return /hant|tw|hk|mo/i.test(browser) ? 'zh-Hant' : 'zh-Hans';
}

const listeners = new Set();
let current;
export function getLanguage() {
  if (!current) {
    let saved;
    try { saved = localStorage.getItem(KEY); } catch { /* storage blocked */ }
    current = preferredLanguage(saved, globalThis.navigator?.language);
  }
  return current;
}

export function setLanguage(language) {
  current = language;
  try { localStorage.setItem(KEY, language); } catch { /* applies until reload */ }
  if (globalThis.document) document.documentElement.lang = language;
  for (const listener of listeners) listener();
}

const subscribe = listener => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

// Returns t(key, values) and re-renders the caller when the language changes.
export function useT() {
  const language = useSyncExternalStore(subscribe, getLanguage);
  return useCallback((key, values) => translate(language, key, values), [language]);
}
