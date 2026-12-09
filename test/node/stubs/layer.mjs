/** Node 测试用的 Layer.js 桩：只记录 toast，方便断言"没有意外的错误提示" */
export const toasts = [];

export const showToast = (message, type = "info") => {
	const toast = {message, type};
	toasts.push(toast);
	return () => { toast.closed = true; };
};

export const clearToasts = () => { toasts.length = 0; };
