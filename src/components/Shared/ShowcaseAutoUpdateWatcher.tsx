import React from 'react';

/**
 * Canlı vitrin koruma kuralı:
 * Uzaktan gönderilen Web OTA güncellemeleri yalnızca yönetim/üye panellerindeki
 * PublicReleaseBanner bildirimine anlık düşer; açık olan TV / PC / Web vitrin
 * ekranı çalışma ortasında ASLA zorla yenilenmez ve veriler kaybolmaz.
 * İndirilen paket bir sonraki uygulama açılışında (çıkıp girildiğinde) temiz şekilde uygulanır.
 */
const ShowcaseAutoUpdateWatcher: React.FC = () => null;

export default ShowcaseAutoUpdateWatcher;
