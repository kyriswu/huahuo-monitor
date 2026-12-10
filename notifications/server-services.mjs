const labels = new Map([
 ['api-server','服务端 API'], ['admin','管理后台'], ['worker','后台任务'],
 ['scheduler','定时任务'], ['h5','H5'], ['voiceprint','声纹服务'],
]);

export function describeServerServices(roles) {
 const services = roles.split(',').map(role=>labels.get(role));
 if (services.includes(undefined) || new Set(services).size !== services.length) return '';
 return services.join(' · ');
}
