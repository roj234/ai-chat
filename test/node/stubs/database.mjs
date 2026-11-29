/** Node 测试用的 database.js 桩 */
export const getImmediateMessages = () => [];

export const dirtyMessages = [];
export const markMessageDirty = m => { dirtyMessages.push(m); };
