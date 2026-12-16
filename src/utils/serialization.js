import {getBlob, uploadBlob} from "../database.js";
import {deepEntries} from "unconscious/common/json-schema-utils.js";
import {showToast} from "../components/Layer.js";
import {prettyError} from "./utils.js";
import {SHA256} from "unconscious/common/SHA256.js";
import {encodeMsg, encodeRawMsg} from "@roj234/msgpack";
import {base64Encode} from "@roj234/shared/base64";
import {msgpack_schema} from "../../common/wire-compression-schema.js";

let uploadingHashes = 0;
let closeToast;
const beforeUpload = (val, n) => {
	uploadingHashes++;
	if (!val.hash && !closeToast) closeToast = showToast("文件上传中\n请勿关闭网页", '', -1);
	return n;
};
const afterUpload = (hash) => {
	if (!--uploadingHashes) {
		closeToast?.();
		closeToast = null;
	}
};

const decodeDollar = (v, zr) => {
	const v1 = v.v;
	switch (v.$) {
		case "Blob": {
			return (zr ? zr.get("blobs/"+v.index) : Promise.resolve()).then(buf =>  {
					if (buf) return new File([buf], v.name, v);
					throw "找不到引用的 Blob 对象 #"+v.index;
				}
			);
		}
		case "BlobH":return getBlob(v);
		case "Map":return new Map(v1);
		case "Set":return new Set(v1);
		case "Date":return new Date(v1);
		case "RegExp": {
			const pos = v1.lastIndexOf('/');
			return new RegExp(v1.slice(1, pos), v1.slice(pos+1));
		}
		case "BigInt":return BigInt(v1);
		default: return v;
	}
};

/**
 * @template {Object} T
 * @param {T} input
 * @param {ZipReader=} zr
 * @return {Promise<T>}
 */
export const decodeObjects = async (input, zr) => {
	if (input?.$) return decodeDollar(input, zr);
	const promises = [];
	for (const [val, own, key] of deepEntries(input)) {
		if (val?.$) {
			const p = decodeDollar(val, zr);
			if (p instanceof Promise) {
				promises.push(p.then(v => own[key] = v));
			} else {
				own[key] = p;
			}
		}
	}
	await Promise.all(promises);
	return input;
};

/**
 *
 * @param {Object} input
 * @param {Map<any, Object>} replacer
 * @param {ZipWriter=} zipWriter
 * @return {Promise<void>}
 */
export const encodeObjects = (input, replacer, zipWriter) => {
	const promises = [];
	for (const [val, obj, key] of deepEntries(input)) {
		const fn = val?.constructor;
		switch (fn) {
			case Blob:
			case File:
				if (zipWriter) {
					promises.push(val.arrayBuffer().catch(e => {
						showToast("附件" + JSON.stringify(val.name ?? val.hash) + "读取失败，它将被替换为空文件", 'error');
						return new ArrayBuffer(0);
					}).then(ab => {
						const blobIndex = zipWriter.fileCount().toString(36);

						replacer.set(val, {
							$: "Blob",
							type: val.type,
							lastModified: val.lastModified,
							name: val.name,
							index: blobIndex
						});

						return zipWriter.add("blobs/" + blobIndex, new Uint8Array(ab));
					}));
				} else {
					if (val.hash) {
						replacer.set(val, {
							$: "BlobH",
							hash: val.hash,
							name: val.name
						});
					} else {
						const p = beforeUpload(val, uploadBlob(val)).then(hash => {
							const cloudData = {
								$: "BlobH",
								hash,
								name: val.name
							};
							replacer.set(val, cloudData);
							afterUpload();
							return getBlob(cloudData).then((fakeBlob) => {
								obj[key] = fakeBlob;
								replacer.set(fakeBlob, cloudData);
							});
						});
						promises.push(p);
						p.catch(err => {
							afterUpload();
							showToast(`附件 ${val.name} 上传失败\n`+prettyError(err), 'error', 30000);
						});
					}
				}
				break;
			case Map:
			case Set:
				replacer.set(val, {
					$: fn.name,
					v: [...val]
				});
			break;
			case Date:
				replacer.set(val, {
					$: fn.name,
					v: val.getTime()
				});
			break;
			case RegExp:
			case BigInt:
				replacer.set(val, {
					$: fn.name,
					v: val.toString()
				});
			break;
		}
	}
	return Promise.all(promises);
};

export const serializeJSON = async (obj, space, zipWriter) => {
	const mapping = new Map;
	await encodeObjects(obj, mapping, zipWriter);
	return JSON.stringify(obj, mapping.size ? (_, value) => mapping.get(value) ?? value : null, space);
};

/**
 * @param {Object} obj
 * @returns {Promise<string>}
 */
export const objectIdentityHash = async obj => {
	const mapping = new Map;
	await encodeObjects(obj, mapping);
	const hasher = new SHA256();
	encodeRawMsg(obj, (data) => hasher.update(data), {
		sortKeys: true,
		replacer: mapping.size ? (value) => mapping.get(value) ?? value : null
	});
	return base64Encode(new Uint8Array(hasher.digest()), true);
};

export const serializeMsgpack = async (obj) => {
	const mapping = new Map;
	await encodeObjects(obj, mapping);
	return encodeMsg(obj, msgpack_schema, mapping.size ? (value) => mapping.get(value) ?? value : null);
};