// Vzhooh — Russian for Undertone (sound mode). Not part of Undertone. Copied into public/sound/vz-ru.js by
// scripts/sound-vendor.mjs and loaded first on every Undertone page.
//
// Undertone's code stays as it is: this layer swaps the English text on screen for Russian and back,
// following the language chosen in Vzhooh (localStorage "vz.lang"). New, unknown text from a future
// Undertone version simply stays English. Text written by people (messages, posts, names, codes) is never touched.
// In both languages the app is called Vzhooh (ВЖУХ-Х) here: Undertone's name stays only in the small credit
// line at the bottom (.vzcredit), next to its author and the MIT license.
(function () {
  'use strict';

  // ---------- language ----------
  const wanted = () => {
    try { const v = JSON.parse(localStorage.getItem('vz.lang') || 'null'); if (v === 'ru' || v === 'en') return v; } catch (_) { /* ignore */ }
    return /^ru/i.test(navigator.language || '') ? 'ru' : 'en';
  };
  let ru = wanted() === 'ru';

  const pl = (n, one, few, many) => { n = Math.abs(+n) % 100; const d = n % 10; return n > 10 && n < 20 ? many : d > 1 && d < 5 ? few : d === 1 ? one : many; };
  const comma = s => String(s).replace(/(\d)\.(\d)/g, '$1,$2');

  // ---------- words ----------
  const NAV = { Feed: 'Лента', Messages: 'Сообщения', Nearby: 'Рядом', You: 'Профиль' };
  const STATE = { 'Mic off': 'Микрофон выкл.', Sending: 'Передача', Receiving: 'Приём', Listening: 'Слушаю' };
  const SPEED = {
    Far: 'Далеко', Steady: 'Устойчиво', Room: 'Комната', Quick: 'Быстро', Near: 'Близко', 'Old silent': 'Старый тихий', Silent: 'Беззвучный',
    Turbo: 'Турбо', 'Wave 16': 'Волна 16', 'Wave 32': 'Волна 32', 'Wave 64': 'Волна 64',
  };
  const BAND = { Strong: 'Сильный', Quiet: 'Тихий', Audible: 'Слышимый', strong: 'сильный', quiet: 'тихий', audible: 'слышимый' };
  const MODE = { Ultrasound: 'Ультразвук', Ringtone: 'Мелодия', Chirp: 'Чирп' };
  const STAGE = {
    'waiting for microphone access': 'Не дождались доступа к микрофону.', 'starting audio': 'Звук не успел запуститься.',
    'preparing the decoder': 'Декодер не успел подготовиться.', 'waiting for microphone audio': 'С микрофона так и не пришёл звук.',
  };

  // Whole texts.
  const T = {
    // header and tabs (outside the bottom menu too)
    Feed: 'Лента', Messages: 'Сообщения', Nearby: 'Рядом', Ultrasound: 'Ультразвук', Chirp: 'Чирп',
    Room: 'Комната', Quick: 'Быстро', Near: 'Близко', Far: 'Далеко', Steady: 'Устойчиво', Turbo: 'Турбо',
    '· waiting to send:': '· ждут отправки:', 'Save name': 'Сохранить имя', contact: 'контакт',
    Vzhooh: 'ВЖУХ-Х', 'Undertone feed': 'Лента', 'Built by': 'Автор:',
    'Based on Undertone © sparkyniner (Sairaj Balaji) · MIT License': 'Основано на Undertone © sparkyniner (Sairaj Balaji) · лицензия MIT', Main: 'Главное меню', 'Turn on': 'Включить', 'Starting…': 'Запуск…',
    'Mic off': 'Микрофон выкл.', Dismiss: 'Закрыть', Listening: 'Слушаю', Receiving: 'Приём', Sending: 'Передача',
    'Built by Sairaj Balaji · LinkedIn (opens in a new tab)': 'Автор — Sairaj Balaji · LinkedIn (откроется в новой вкладке)',
    'Sairaj Balaji on LinkedIn (opens in a new tab)': 'Sairaj Balaji в LinkedIn (откроется в новой вкладке)',
    // feed
    'Local feed': 'Местная лента', 'Public posts travel between nearby phones by sound.': 'Публичные посты передаются между соседними телефонами звуком.',
    'What’s happening nearby?': 'Что происходит рядом?', 'Write a public post': 'Написать публичный пост',
    'How long phones keep your post': 'Сколько телефоны хранят ваш пост', 'How long to keep your post': 'Сколько хранить пост',
    'No expiry': 'Без срока', '1 hour': '1 час', '1 day': '1 день', '1 week': '1 неделя', Post: 'Опубликовать',
    Everyone: 'Все', 'People I know': 'Знакомые', 'How the feed works': 'Как работает лента', 'How it works': 'Как это работает',
    'Public posts travel from phone to phone.': 'Публичные посты передаются от телефона к телефону.',
    'No posts yet': 'Постов пока нет', 'No posts from this person': 'У этого человека нет постов',
    'No posts from people you know yet': 'От знакомых постов пока нет', Everything: 'Все',
    Reply: 'Ответить', Dispute: 'Оспорить', 'Undo dispute': 'Снять возражение', Withdraw: 'Отозвать', Link: 'Ссылка',
    'show all': 'показать всё', cancel: 'отмена', 'in reply to': 'в ответ на',
    'That post is not on this device yet.': 'Этого поста пока нет на устройстве.',
    you: 'вы', trusted: 'доверие', vouched: 'поручились', muted: 'скрыт',
    // you
    'Your profile': 'Ваш профиль', 'Copy device ID': 'Скопировать ID устройства', 'Edit name': 'Изменить имя', 'Display name': 'Имя',
    'Your public name': 'Ваше публичное имя', Cancel: 'Отмена', Save: 'Сохранить', People: 'Люди', 'How trust works': 'Как работает доверие',
    Trust: 'Доверять', Vouch: 'Поручиться', Mute: 'Скрыть', 'Stop trusting': 'Не доверять', 'Stop vouching': 'Отозвать поручительство', Unmute: 'Показать',
    'No people yet': 'Людей пока нет', 'People appear here when their posts reach this device.': 'Люди появятся здесь, когда их посты дойдут до этого устройства.',
    'Unnamed device': 'Устройство без имени', 'Device storage': 'Память устройства', Manage: 'Управление', 'Public posts': 'Публичные посты',
    'Remove saved posts. Keep private messages and sealed packets.': 'Удалить сохранённые посты. Личные сообщения и запечатанные пакеты останутся.',
    'Delete posts': 'Удалить посты', 'Sealed packets': 'Запечатанные пакеты',
    'Clear outgoing messages and relays. Keep your conversations and contacts.': 'Очистить исходящие сообщения и пересылки. Переписки и контакты останутся.',
    'Clear packets': 'Очистить пакеты', 'Device identity': 'Личность устройства',
    'Replace your keys and erase contacts, private messages and sealed packets. Keep public posts and settings.': 'Заменить ключи и стереть контакты, личные сообщения и запечатанные пакеты. Публичные посты и настройки останутся.',
    'New identity': 'Новая личность', 'Start over': 'Начать заново',
    'Erase all Undertone data for this site in this browser and create a fresh identity.': 'Стереть все данные звукового режима на этом сайте в этом браузере и создать новую личность.',
    'Erase all data': 'Стереть всё', 'Name saved': 'Имя сохранено', 'Device ID copied': 'ID устройства скопирован', 'Copy your device ID': 'Скопируйте ID устройства',
    // messages
    'Message settings': 'Настройки сообщений', 'End-to-end encrypted': 'Сквозное шифрование', 'Add contact': 'Добавить контакт',
    'Add a contact first': 'Сначала добавьте контакт', 'New group': 'Новая группа', 'No conversations yet': 'Переписок пока нет',
    'Meet in person and tap': 'Встретьтесь лично и нажмите', 'on both phones to start a private conversation.': 'на обоих телефонах, чтобы начать личную переписку.',
    'A nearby phone is adding a contact. If you’re together, tap': 'Телефон рядом добавляет контакт. Если вы вместе, нажмите',
    'Music messages': 'Музыкальные сообщения', 'Send or receive a message in a song': 'Отправить или получить сообщение внутри песни',
    Security: 'Безопасность', Passcode: 'Код-пароль', 'Lock now': 'Заблокировать', Change: 'Изменить', 'Set passcode': 'Задать код-пароль',
    'Your contacts, keys and messages are encrypted on this device.': 'Контакты, ключи и сообщения на этом устройстве зашифрованы.',
    'Anyone with access to this device can read your messages.': 'Любой, у кого есть доступ к устройству, может прочитать ваши сообщения.',
    'Privacy and data': 'Конфиденциальность и данные', 'In transit.': 'При передаче.', 'Nearby listeners': 'Слушающие рядом',
    'Contacts.': 'Контакты.', 'Receive keys': 'Ключи приёма', 'Erase private data': 'Стереть личные данные',
    'Private messages are locked': 'Личные сообщения заблокированы', Unlock: 'Разблокировать', 'Checking…': 'Проверяю…',
    'That passcode is not right.': 'Неверный код-пароль.', 'Unlock Messages': 'Разблокировать сообщения',
    Details: 'Подробнее', 'All conversations': 'Все переписки', 'No messages yet': 'Сообщений пока нет', Members: 'Участники', You: 'Вы',
    Rename: 'Переименовать', 'Leave group': 'Выйти из группы', 'Check code when you met:': 'Код проверки при встрече:', Id: 'ID',
    'Remove contact': 'Удалить контакт', 'Private message': 'Личное сообщение', 'Send message': 'Отправить сообщение',
    'Message lifetime': 'Срок жизни сообщения', 'Expires in 1 day': 'Исчезнет через 1 день', 'Expires in 1 week': 'Исчезнет через 1 неделю',
    'Expires in 30 days': 'Исчезнет через 30 дней', 'Expires in 7 days': 'Исчезнет через 7 дней',
    'signature does not match a member': 'подпись не совпадает ни с одним участником',
    'Added in person · say hello': 'Добавлен при встрече · поздоровайтесь', 'Group name': 'Название группы', 'Create group': 'Создать группу',
    'Give it a name and pick at least one contact': 'Назовите группу и выберите хотя бы один контакт',
    'Group made. Invitations are on their way.': 'Группа создана. Приглашения отправляются.',
    'Change passcode': 'Изменить код-пароль', 'Set a passcode': 'Задать код-пароль', 'If you forget it, they cannot be recovered.': 'Если забудете его, восстановить их будет нельзя.',
    'New passcode (4+ characters)': 'Новый код-пароль (от 4 символов)', 'Confirm passcode': 'Повторите код-пароль', 'Save passcode': 'Сохранить код-пароль',
    'Turn off': 'Отключить', 'Use at least 4 characters. Longer is much harder to guess.': 'Минимум 4 символа. Чем длиннее, тем сложнее подобрать.',
    'The two do not match.': 'Коды не совпадают.', 'Saving…': 'Сохраняю…', 'Passcode set': 'Код-пароль задан', Name: 'Имя', Saved: 'Сохранено',
    'Saved. Turn on Undertone to send.': 'Сохранено. Нажмите «Включить», чтобы отправить.',
    'Saved. Turn on Undertone to share your post.': 'Сохранено. Нажмите «Включить», чтобы пост ушёл в эфир.',
    // pairing
    'Contact added': 'Контакт добавлен', 'Compare codes': 'Сверьте коды', 'Add a contact': 'Добавить контакт', 'Try again': 'Повторить',
    'Close this window and unlock Messages to continue.': 'Закройте окно и разблокируйте сообщения, чтобы продолжить.',
    Open: 'Откройте', 'Messages → Add contact': 'Сообщения → Добавить контакт', 'on the other device.': 'на другом устройстве.',
    'Compare the six digits on both screens.': 'Сверьте шесть цифр на обоих экранах.',
    'Saved on this device': 'Сохранено на этом устройстве', 'Nearby device': 'Устройство рядом',
    'Confirm the same code on the other device too.': 'Подтвердите тот же код и на другом устройстве.', 'Contact name': 'Имя контакта', 'Their name': 'Имя собеседника',
    'Wait until both screens show this exact code, then confirm on both devices.': 'Дождитесь, пока на обоих экранах будет именно этот код, затем подтвердите на обоих устройствах.',
    'Yes, same code': 'Да, код совпадает', No: 'Нет', Done: 'Готово', Close: 'Закрыть',
    'Allow microphone access when prompted.': 'Разрешите доступ к микрофону, когда браузер спросит.',
    'The code appears after the devices exchange keys.': 'Код появится, когда устройства обменяются ключами.',
    'Starting the microphone': 'Включаю микрофон', 'Waiting for a clear moment': 'Жду тишины в эфире', 'Sending public keys': 'Отправляю открытые ключи',
    'Replying to the other device': 'Отвечаю другому устройству', 'Sending an invitation': 'Отправляю приглашение',
    'Listening for the other device': 'Слушаю другое устройство', 'Waiting for public keys': 'Жду открытые ключи', 'Retrying the exchange': 'Повторяю обмен',
    'Device found. Exchanging keys': 'Устройство найдено. Обмен ключами', 'Finishing the exchange': 'Завершаю обмен',
    Pairing: 'Сопряжение', 'Find device': 'Поиск устройства', 'Exchange keys': 'Обмен ключами', 'Contact saved': 'Контакт сохранён', 'Your turn': 'Ваша очередь',
    // progress of a message
    'Nearby device confirmed': 'Устройство рядом подтвердило', 'Sent by sound': 'Отправлено звуком', 'Turn on to send': 'Включите, чтобы отправить',
    'Audio paused': 'Звук на паузе', 'Waiting for receipt': 'Жду подтверждения', 'Send interrupted': 'Отправка прервана', Retrying: 'Повторяю',
    Queued: 'В очереди', 'Waiting for a device': 'Жду устройство',
    // nearby
    'Microphone off': 'Микрофон выключен', 'Find phones': 'Найти телефоны', Sound: 'Звук', 'Ringtone mode': 'Режим мелодии',
    'Preview ringtone': 'Прослушать мелодию', Preview: 'Прослушать', 'Playing…': 'Играет…', 'Could not play the sample.': 'Не удалось воспроизвести образец.',
    'Frequency bands': 'Частотные диапазоны', 'Find a noise source': 'Найти источник шума', 'Find the source': 'Найти источник', 'Stop finding': 'Остановить поиск',
    'Measure the range': 'Измерить дальность', 'Test signal delivery at different distances': 'Проверить доставку сигнала на разных расстояниях',
    'Settings and air log': 'Настройки и журнал эфира', Speed: 'Скорость', 'Ultrasound range': 'Дальность ультразвука', 'Data bursts': 'Пакеты данных',
    Band: 'Диапазон', Volume: 'Громкость', 'Microphone level': 'Уровень микрофона', '"Room is loud" level (Ultrasound only)': 'Порог «в комнате шумно» (только ультразвук)',
    'Air log': 'Журнал эфира', 'Every frame sent and received. Paste this when something does not arrive.': 'Все отправленные и принятые кадры. Пришлите журнал, если что-то не доходит.',
    'Automatic · chirps and single tones': 'Автоматически · чирпы и одиночные тоны', 'Room — 4 B/s, works while phones move': 'Комната — 4 Б/с, работает, пока телефоны двигаются',
    'Quick — 7 B/s, works while phones move': 'Быстро — 7 Б/с, работает, пока телефоны двигаются', 'Steady — 2.5 B/s, phones must lie still': 'Устойчиво — 2,5 Б/с, телефоны должны лежать неподвижно',
    'Far — 1.5 B/s, longest reach, phones must lie still': 'Далеко — 1,5 Б/с, наибольшая дальность, телефоны неподвижны', 'Near — 12 B/s, about a metre': 'Близко — 12 Б/с, около метра',
    'Old silent — 7 B/s, short reach': 'Старый тихий — 7 Б/с, малая дальность', 'Turbo — 24 B/s, close; may hiss on some speakers': 'Турбо — 24 Б/с, вблизи; некоторые динамики шипят',
    'Wave 16 — about 40 B/s, close; may hiss': 'Волна 16 — около 40 Б/с, вблизи; возможно шипение', 'Wave 32 — about 70 B/s, very close; may hiss': 'Волна 32 — около 70 Б/с, очень близко; возможно шипение',
    'Wave 64 — about 105 B/s, side by side; may hiss': 'Волна 64 — около 105 Б/с, вплотную; возможно шипение', 'Ultrasound · ggwave + bursts': 'Ультразвук · ggwave + пакеты',
    'Adaptive · 1, 2 or 4 copies': 'Адаптивно · 1, 2 или 4 копии', 'Single copy · shortest': 'Одна копия · быстрее всего', 'Long · 2 copies': 'Дальше · 2 копии',
    'Maximum · 4 copies': 'Максимум · 4 копии', 'Adaptive · C32, C64 and C96': 'Адаптивно · C32, C64 и C96', 'C32 only · extra margin': 'Только C32 · с запасом',
    'Off · ggwave only': 'Выкл. · только ggwave', 'ggwave · 15–19.5 kHz (fixed)': 'ggwave · 15–19,5 кГц (фиксированно)',
    'Automatic: moves away from jamming (recommended)': 'Автоматически: уходит от помех (рекомендуется)',
    'Strong — 17.1–18.6 kHz, reaches furthest; young ears may hear a faint whine': 'Сильный — 17,1–18,6 кГц, дальше всего; молодые могут слышать тонкий писк',
    'Quiet — 18.9–20.4 kHz, inaudible; shorter reach': 'Тихий — 18,9–20,4 кГц, неслышимый; ближе', 'Audible — 4.1–5.6 kHz, everyone hears it': 'Слышимый — 4,1–5,6 кГц, слышат все',
    'Compress private texts before encryption when it saves space. All recipients need v23 or later.': 'Сжимать личные тексты перед шифрованием, если это экономит место. У всех получателей должна быть v23 или новее.',
    'Send failed signal samples to this page’s server for diagnostics (modem bands only)': 'Отправлять образцы непрочитанных сигналов на сервер страницы для диагностики (только диапазоны модема)',
    'Find nearby phones with Undertone open.': 'Найдите телефоны рядом, где открыт «Звук».', 'Listening for other phones.': 'Слушаю другие телефоны.',
    'Listening for phones nearby. Move closer for a faster connection.': 'Слушаю телефоны поблизости. Подойдите ближе — связь будет быстрее.',
    'Starting the microphone…': 'Включаю микрофон…', 'Calling out to phones nearby…': 'Зову телефоны поблизости…', 'Not listening yet.': 'Пока не слушаю.',
    'Sending to the phone nearby…': 'Отправляю телефону рядом…', 'Carrying a sealed message for someone else.': 'Несу запечатанное сообщение для другого человека.',
    'A private message arrived ✓': 'Пришло личное сообщение ✓', 'A nearby device received the sealed packet.': 'Устройство рядом получило запечатанный пакет.',
    'A phone nearby has messages this one lacks. Asking for them…': 'У телефона рядом есть сообщения, которых нет здесь. Запрашиваю…',
    'A phone is nearby. Nothing new to fetch from it.': 'Рядом есть телефон. Нового с него получать нечего.',
    Strong: 'Сильный', Quiet: 'Тихий', Audible: 'Слышимый', off: 'выкл.', Clear: 'Чисто', Noisy: 'Шумно', Jammed: 'Заглушено', 'not used': 'не используется',
    'sending here': 'передача здесь', 'ggwave, Strong and Quiet': 'ggwave, Сильный и Тихий', 'ggwave and Strong': 'ggwave и Сильный', 'A sealed message': 'Запечатанное сообщение',
    'Ringtone · audible only.': 'Мелодия · только слышимая.', 'Discovery, messages and replies use the melody.': 'Поиск, сообщения и ответы идут мелодией.',
    'Uses ggwave for every transmission.': 'Каждая передача идёт через ggwave.', 'Single copy': 'Одна копия', 'Adaptive range': 'Адаптивная дальность',
    'Fast bursts on clear links. Repeats off for sending.': 'Быстрые пакеты при чистой связи. Повторы при отправке выключены.',
    'Fast bursts on clear links. Weak links can use up to four copies. Keep both devices still for best range.': 'Быстрые пакеты при чистой связи. При слабой связи — до четырёх копий. Для лучшей дальности держите устройства неподвижно.',
    'Long range uses repeated ggwave packets. Select Adaptive or Single copy for bursts.': 'Большая дальность использует повторы ggwave. Для пакетов выберите «Адаптивно» или «Одна копия».',
    'Uses the Strong band. If a burst fails, ggwave carries the missing pieces.': 'Использует Сильный диапазон. Если пакет не дошёл, недостающие части несёт ggwave.',
    'Could not start audio. Reload the page and try again.': 'Не удалось запустить звук. Перезагрузите страницу и попробуйте снова.',
    'Sound mode changed. Check the settings on both devices and try again.': 'Звуковой режим изменился. Проверьте настройки на обоих устройствах и попробуйте снова.',
    'Paused: sound mode was switched off.': 'Пауза: звуковой режим выключен.',
    'Storage was reset in another tab. Reload to continue.': 'Хранилище сброшено в другой вкладке. Перезагрузите страницу, чтобы продолжить.',
    'Storage is full: private messages are not being saved.': 'Память заполнена: личные сообщения не сохраняются.',
    'This device\'s storage is full: new messages are not being saved.': 'Память устройства заполнена: новые сообщения не сохраняются.',
    'Could not finish resetting Undertone. Check browser storage and try again.': 'Не удалось до конца сбросить звуковой режим. Проверьте хранилище браузера и попробуйте снова.',
    // music messages
    'Send a private message in a song.': 'Отправьте личное сообщение внутри песни.', 'Audio stays on this device.': 'Звук остаётся на этом устройстве.',
    'Music tools': 'Музыкальные инструменты', Encode: 'Зашифровать', Receive: 'Получить', 'Choose a song': 'Выберите песню', 'or drop it here': 'или перетащите сюда',
    'MP3, WAV, M4A and more': 'MP3, WAV, M4A и другие', '11 sec to 6 min · Up to 80 MB': 'от 11 с до 6 мин · до 80 МБ', Original: 'Оригинал', Encoded: 'С сообщением',
    'Song preview': 'Прослушивание песни', 'Message verified in the WAV': 'Сообщение проверено в WAV', 'Save encoded WAV': 'Сохранить WAV с сообщением',
    Recipient: 'Получатель', 'This device · private test': 'Это устройство · личный тест', 'Private tests open only in this browser.': 'Личный тест открывается только в этом браузере.',
    'to reach someone else.': ', чтобы написать другому человеку.', 'Write a message…': 'Напишите сообщение…', 'Encode in song': 'Вшить в песню',
    'Listen to another device': 'Слушать другое устройство', Listen: 'Слушать', or: 'или', 'Read an audio file': 'Прочитать аудиофайл', 'View Messages →': 'К сообщениям →',
    'How music messages work': 'Как работают музыкальные сообщения', Stereo: 'Стерео', Mono: 'Моно', 'Too long': 'Слишком длинно',
    'Tap Listen and play the encoded song on the other device. Keep this page open. Listening stops when the message arrives.': 'Нажмите «Слушать» и включите песню с сообщением на другом устройстве. Не закрывайте страницу. Прослушивание остановится, когда сообщение придёт.',
    'Choose a longer song or shorten the message.': 'Выберите песню длиннее или сократите сообщение.', 'Reading audio on this device…': 'Читаю звук на этом устройстве…',
    'Audio processing stopped. Try a shorter file.': 'Обработка звука остановлена. Попробуйте файл покороче.', 'Checking the message in the finished WAV…': 'Проверяю сообщение в готовом WAV…',
    'Reading extra error correction.': 'Читаю дополнительную коррекцию ошибок.', 'Signal found.': 'Сигнал найден.', 'Heard part of the message': 'Услышана часть сообщения',
    'Encoding your song…': 'Вшиваю сообщение в песню…', 'Private test on this device': 'Личный тест на этом устройстве', 'Private test decoded.': 'Личный тест расшифрован.',
    'Verified and saved in Messages.': 'Проверено и сохранено в «Сообщениях».', 'Looking for a message in the recording…': 'Ищу сообщение в записи…',
    'Listening stopped.': 'Прослушивание остановлено.', 'Stop listening': 'Остановить', 'Waiting for microphone access…': 'Жду доступа к микрофону…',
    'Very little sound is reaching the mic. Check its input and move it closer to the speaker.': 'До микрофона доходит очень мало звука. Проверьте вход и поднесите микрофон ближе к динамику.',
    'This device is filtering microphone audio. That can reduce range.': 'Это устройство фильтрует звук микрофона. Это может уменьшить дальность.',
    'Listening. Play the encoded song from the beginning.': 'Слушаю. Включите песню с сообщением с самого начала.',
    'No complete message heard. Try importing the WAV instead.': 'Целое сообщение не услышано. Попробуйте открыть WAV-файл.',
    'Microphone access was denied. You can still read a file.': 'Доступ к микрофону запрещён. Файл всё равно можно прочитать.',
    'Listening paused. Tap Listen to start again.': 'Прослушивание на паузе. Нажмите «Слушать», чтобы продолжить.',
    'Check your passcode and try again.': 'Проверьте код-пароль и попробуйте снова.',
    'This is a test for this browser only. To reach another phone, choose its paired contact and encode again.': 'Это тест только для этого браузера. Чтобы отправить на другой телефон, выберите его контакт и вшейте сообщение заново.',
    'Use v23.4 or later on both devices. Start Listen on the other phone and play Encoded.': 'Нужна v23.4 или новее на обоих устройствах. Включите «Слушать» на другом телефоне и воспроизведите «С сообщением».',
    'Let at least two copies play if reception is weak.': 'При слабом приёме дайте прозвучать хотя бы двум копиям.',
    'Play through the end. If the message doesn’t arrive, replay the same WAV while Listen stays on.': 'Доиграйте до конца. Если сообщение не пришло, включите тот же WAV ещё раз, не выключая «Слушать».',
    'Edit the message or change the song to encode again.': 'Измените сообщение или песню, чтобы вшить заново.',
    'Undertone v23.13': 'Undertone v23.13',
    // range test
    'Range test': 'Проверка дальности', Off: 'Выкл.', Distance: 'Расстояние', 'One metre less': 'На метр меньше', 'Distance in metres': 'Расстояние в метрах',
    'One metre more': 'На метр больше', 'Update the distance each time you move. Leave it blank on the stationary device.': 'Меняйте расстояние при каждом перемещении. На неподвижном устройстве оставьте поле пустым.',
    'Signals received': 'Принято сигналов', 'Turn on, then start sending on the other device.': 'Включите, затем начните отправку на другом устройстве.',
    'Send from this device': 'Отправка с этого устройства', 'Ringtone · audible': 'Мелодия · слышимая', 'Ultrasound · ggwave': 'Ультразвук · ggwave',
    'Ultrasound · fast burst': 'Ультразвук · быстрый пакет', 'Ultrasound · 2 copies': 'Ультразвук · 2 копии', 'Ultrasound · 4 copies': 'Ультразвук · 4 копии',
    'Coherent 32': 'Когерентный 32', 'Coherent 64': 'Когерентный 64', 'Coherent 96 · 8-PSK': 'Когерентный 96 · 8-PSK', 'Steady (devices lying still)': 'Устойчиво (устройства неподвижны)',
    'Far (devices lying still)': 'Далеко (устройства неподвижны)', 'Audible ringtone': 'Слышимая мелодия', 'ggwave (15–19.5 kHz)': 'ggwave (15–19,5 кГц)',
    'Strong (17–18.6 kHz)': 'Сильный (17–18,6 кГц)', 'Quiet (18.9–20.4 kHz)': 'Тихий (18,9–20,4 кГц)', 'Signal size': 'Размер сигнала', 'Short (quicker test)': 'Короткий (быстрее проверка)',
    'Full message piece': 'Полная часть сообщения', 'Packed · 146 B': 'Плотный · 146 Б', 'Only the audible ringtone is enabled. Turn it off in': 'Включена только слышимая мелодия. Выключите её в',
    'to test other speeds.': ', чтобы проверить другие скорости.', 'Stop after 10 signals': 'Остановиться после 10 сигналов', 'Start sending': 'Начать отправку', 'Stop sending': 'Остановить отправку',
    'Send 10 signals': 'Отправить 10 сигналов', 'Results on this device': 'Результаты на этом устройстве', Arrived: 'Дошло', Success: 'Успех', Signal: 'Сигнал',
    'No results yet.': 'Результатов пока нет.', 'Copy results': 'Скопировать результаты', 'Results to copy': 'Результаты для копирования', 'How to measure': 'Как измерять',
    'Signal log': 'Журнал сигналов', Ringtone: 'Мелодия', and: 'и', Copied: 'Скопировано', 'Clear all results on this device?': 'Стереть все результаты на этом устройстве?',
    'Sending. This device cannot listen while it sends.': 'Отправка. Во время отправки устройство не слушает.', 'A signal is arriving…': 'Идёт сигнал…',
    'Waiting for the first signal from the other device.': 'Жду первый сигнал с другого устройства.', 'Everyone nearby can hear the ringtone.': 'Мелодию слышат все рядом.',
    'Stay at each distance for at least 10 signals.': 'Оставайтесь на каждом расстоянии минимум 10 сигналов.', Silent: 'Беззвучный', 'ggwave fast': 'ggwave быстрый', 'not set': 'не задано',
    Unknown: 'Неизвестно', 'No results yet': 'Результатов пока нет', On: 'Вкл.', 'set complete': 'серия завершена',
    'nothing heard for 3 minutes: is the other device still sending?': '3 минуты ничего не слышно: другое устройство ещё отправляет?',
    'key not received yet': 'ключ ещё не получен', 'Coherent 32': 'Когерентный 32', 'Coherent 64': 'Когерентный 64', 'Coherent 96': 'Когерентный 96',
    'ggwave ×2': 'ggwave ×2', 'ggwave ×4': 'ggwave ×4', quiet: 'тихий', packed: 'упакованный', full: 'полный',
    // errors that can reach the screen
    Stopped: 'Остановлено', 'Audio stopped': 'Звук остановлен', 'Already listening': 'Уже слушаю', 'Listening stopped': 'Прослушивание остановлено',
    'modem not started': 'модем не запущен', 'already sending': 'уже идёт передача', 'Ringtone needs the audible band': 'Для мелодии нужен слышимый диапазон',
    'Write this in a post to link here:': 'Вставьте это в пост, чтобы сослаться сюда:',
    'Save unreadable ultrasonic signals on the computer serving this page. Audible signals are never saved. Needs Wi-Fi.': 'Сохранять непрочитанные ультразвуковые сигналы на компьютере, с которого открыта страница. Слышимые сигналы не сохраняются. Нужен Wi‑Fi.',
    'Turn on the phone and keep this page open. Stand 1 m away and set the distance to 1 on the phone.': 'Включите телефон и не закрывайте эту страницу. Отойдите на 1 м и укажите на телефоне расстояние 1.',
    'Choose a speed on the laptop and send 10 signals. For an audible test, use': 'Выберите скорость на ноутбуке и отправьте 10 сигналов. Для слышимой проверки используйте',
    '. To compare Strong band speeds, try': '. Чтобы сравнить скорости Сильного диапазона, попробуйте', 'at the same distance.': 'на том же расстоянии.',
    'Let the full set finish. The receiver can count missed signals once at least one arrives. If none arrive, record 0 of 10 yourself.': 'Дождитесь конца серии. Приёмник посчитает пропуски, когда дойдёт хотя бы один сигнал. Если не дошло ни одного — запишите 0 из 10 сами.',
    'The reach is the last distance where 90% or more arrive.': 'Дальность — последнее расстояние, где доходит 90% и больше.',
    'For the other direction, stop the laptop and start sending on the phone. Set the distance on the phone as before; the laptop shows the results.': 'Для обратного направления остановите ноутбук и начните отправку с телефона. Расстояние задавайте на телефоне, как раньше; результаты покажет ноутбук.',
    'B/s estimates useful bytes per second, including missed signals and pauses. Packed signals carry 100 useful bytes and full pieces carry 40.': 'Б/с — полезные байты в секунду с учётом пропусков и пауз. Плотный сигнал несёт 100 полезных байт, полная часть — 40.',
  };

  // Long, unambiguous sentences and pieces: replaced wherever they appear (also inside longer texts and dialogs).
  const PH = [
    ['Turn on Undertone and allow microphone access on both phones. Leave the app open to exchange posts by sound, even without Wi-Fi or mobile data. Posts are signed with your device key. Other phones can read and pass them on. You can write while the mic is off.',
      'Нажмите «Включить» и разрешите доступ к микрофону на обоих телефонах. Держите приложение открытым, чтобы обмениваться постами звуком — даже без Wi‑Fi и мобильного интернета. Посты подписываются ключом устройства. Другие телефоны могут читать их и передавать дальше. Писать можно и при выключенном микрофоне.'],
    ['Turn on Undertone to pick up nearby posts, or write the first one now.', 'Нажмите «Включить», чтобы ловить посты поблизости, или напишите первый.'],
    ['Nearby posts can take a minute or more to arrive. Keep Undertone open while you wait.', 'Посты поблизости могут идти минуту и дольше. Не закрывайте «Звук», пока ждёте.'],
    ['Posts from people you trust or who have been vouched for will appear here.', 'Здесь появятся посты людей, которым вы доверяете или за которых поручились.'],
    ['Your device signs each public post. Changing your name publishes a signed update.', 'Ваше устройство подписывает каждый публичный пост. Смена имени публикует подписанное обновление.'],
    ['keeps more of someone’s posts and adds them to People I know. Only you see this choice.', '— хранить больше постов человека и добавить его в «Знакомые». Этот выбор видите только вы.'],
    ['publicly recommends someone. Phones that trust you keep more of that person’s posts.', '— публично рекомендовать человека. Телефоны, которые доверяют вам, хранят больше его постов.'],
    ['hides someone’s posts and stops your device from carrying them. Unknown authors get limited storage.', '— скрыть посты человека и не передавать их дальше. Незнакомым авторам выделяется ограниченное место.'],
    ['Messages are encrypted here. Other phones can relay them without reading the contents or seeing who they’re for. Message lengths are padded.', 'Сообщения шифруются на этом устройстве. Другие телефоны могут передавать их дальше, не читая содержимое и не видя адресата. Длина сообщений выравнивается.'],
    ['can still detect when phones transmit and roughly how much data they exchange.', 'всё же могут заметить, когда телефоны передают сигнал и примерно сколько данных.'],
    ['Compare the codes on both screens before adding someone. If they differ, cancel the exchange. Group members sign their messages.', 'Перед добавлением сверьте коды на обоих экранах. Если они разные — отмените обмен. Участники групп подписывают свои сообщения.'],
    ['Once an old key is deleted, this device can no longer decrypt transmissions made to it.', 'После удаления старого ключа это устройство уже не сможет расшифровать переданное на него.'],
    ['Enter this phone\'s passcode. While locked, this phone still carries sealed messages for others, and keeps the ones for you until you unlock.', 'Введите код-пароль этого телефона. Пока сообщения заблокированы, телефон по-прежнему передаёт запечатанные сообщения других и хранит ваши до разблокировки.'],
    ['Messages stay encrypted as other phones pass them along. Delivery can take a minute or more. Keep both screens awake.', 'Сообщения остаются зашифрованными, пока другие телефоны передают их дальше. Доставка может занять минуту и больше. Не давайте экранам гаснуть.'],
    ['Each member gets an invitation, sealed to them. Group messages are sealed with a key only members hold, and signed by whoever wrote them.', 'Каждый участник получает запечатанное для него приглашение. Сообщения группы запечатаны ключом, который есть только у участников, и подписаны автором.'],
    ['Your contacts, keys and private messages are then stored encrypted, and need the passcode each time Undertone opens.', 'Тогда контакты, ключи и личные сообщения хранятся зашифрованными, и при каждом открытии «Звука» нужен код-пароль.'],
    ['Pairing can take a minute or more. Keep both screens awake and the devices close together.', 'Сопряжение может занять минуту и больше. Не давайте экранам гаснуть и держите устройства рядом.'],
    ['Pairing timed out. Open Add contact on both devices and try again.', 'Время сопряжения вышло. Откройте «Добавить контакт» на обоих устройствах и попробуйте снова.'],
    ['Could not play the pairing sound. Check the speaker and try again.', 'Не удалось воспроизвести звук сопряжения. Проверьте динамик и попробуйте снова.'],
    ['Microphone unavailable. Allow microphone access for this page and try again.', 'Микрофон недоступен. Разрешите доступ к микрофону для этой страницы и попробуйте снова.'],
    ['Audio is paused. Bring this page to the front and try again.', 'Звук приостановлен. Откройте эту страницу на экране и попробуйте снова.'],
    ['The microphone disconnected. Reload this page to reconnect it.', 'Микрофон отключился. Перезагрузите страницу, чтобы подключить его снова.'],
    ['Codes did not match. No contact was added. Try again with only the two devices nearby.', 'Коды не совпали. Контакт не добавлен. Попробуйте снова, когда рядом только эти два устройства.'],
    ['This contact ID is already in use. The existing contact was kept.', 'Этот ID контакта уже занят. Существующий контакт сохранён.'],
    ['Could not save this contact. Free some browser storage and tap Yes again.', 'Не удалось сохранить контакт. Освободите место в браузере и снова нажмите «Да».'],
    ['Loudest band right now. Walk around slowly: the number rises as you get closer. A jammer is usually a small speaker.', 'Самый громкий диапазон сейчас. Медленно обойдите помещение: число растёт по мере приближения. Глушилка — обычно небольшой динамик.'],
    ['Use an audible melody instead of ultrasound on both phones. Discovery also plays the tune. Range may vary.', 'Слышимая мелодия вместо ультразвука на обоих телефонах. Поиск устройств тоже звучит мелодией. Дальность может отличаться.'],
    ['Use the audible band when both quiet bands are jammed. Everyone nearby will hear the messages as a warble, and a jammer would have to be loud enough for everyone to hear too.', 'Включайте слышимый диапазон, когда оба тихих заглушены. Все рядом услышат сообщения как трель, а глушилке тоже придётся быть такой громкой, чтобы её слышали все.'],
    ['Clear links can use S96 for short private texts or both bands for larger transfers. Keep both devices still. You may hear a faint hiss.', 'При чистой связи короткие личные тексты могут идти через S96, а крупные передачи — в обоих диапазонах. Держите устройства неподвижно. Возможно лёгкое шипение.'],
    ['Packed data on clear links. Keep both phones still.', 'Плотные данные при чистой связи. Держите оба телефона неподвижно.'],
    ['Noise overlaps the ringtone. Bring the devices closer or try a quieter spot.', 'Шум перекрывает мелодию. Сблизьте устройства или найдите место потише.'],
    ['Noise overlaps the ggwave signal. Try moving the devices closer or away from the noise.', 'Шум перекрывает сигнал ggwave. Сблизьте устройства или отойдите от источника шума.'],
    ['Set Band to Automatic so Undertone can move away from it.', 'Выберите диапазон «Автоматически», чтобы звуковой режим мог уйти от помехи.'],
    ['Both quiet bands are blocked. Allow the audible band under Settings, or find the source.', 'Оба тихих диапазона заглушены. Разрешите слышимый диапазон в настройках или найдите источник.'],
    ['Every band is blocked here. Find the source, or carry messages to another room.', 'Здесь заглушены все диапазоны. Найдите источник или перенесите сообщения в другое помещение.'],
    ['Open Undertone directly over HTTPS or on localhost to use the microphone.', 'Чтобы пользоваться микрофоном, откройте ВЖУХ-Х по HTTPS.'],
    ['Open Undertone over HTTPS or localhost to use the microphone.', 'Чтобы пользоваться микрофоном, откройте ВЖУХ-Х по HTTPS.'],
    ['Allow the microphone for this site in your browser.', 'Разрешите этому сайту микрофон в настройках браузера.'],
    ['On Android, turn on Microphone access and check Settings → Apps → your browser → Permissions → Microphone.', 'На Android включите доступ к микрофону и проверьте «Настройки → Приложения → ваш браузер → Разрешения → Микрофон».'],
    ['Microphone access blocked.', 'Доступ к микрофону заблокирован.'],
    ['If you opened a link inside another app, try your browser directly.', 'Если ссылка открыта внутри другого приложения, откройте её прямо в браузере.'],
    ['No microphone found. Connect a microphone or choose an available input, then try again.', 'Микрофон не найден. Подключите микрофон или выберите доступный вход и попробуйте снова.'],
    ['The microphone is unavailable. Close other apps or tabs using it and try again.', 'Микрофон занят. Закройте другие приложения или вкладки, которые его используют, и попробуйте снова.'],
    ['Keep this tab visible and try again.', 'Не уходите с этой вкладки и попробуйте снова.'],
    ['Audio was interrupted.', 'Звук прервался.'],
    ['Audio unavailable. Open this page directly in a current browser and try again.', 'Звук недоступен. Откройте страницу напрямую в современном браузере и попробуйте снова.'],
    ['This stops transfers and reloads open Undertone tabs on this site. Unsaved drafts will be lost. Copies on other devices stay. This cannot be undone.', 'Передачи остановятся, открытые вкладки «Звука» на этом сайте перезагрузятся. Несохранённые черновики пропадут. Копии на других устройствах останутся. Отменить это нельзя.'],
    ['Delete all saved public posts? Your identity, contacts, private messages and sealed packets stay.', 'Удалить все сохранённые публичные посты? Личность, контакты, личные сообщения и запечатанные пакеты останутся.'],
    ['Clear every sealed packet, including relays and messages awaiting delivery? Undelivered messages may be lost. Your contacts and conversation history stay.', 'Очистить все запечатанные пакеты, включая пересылки и сообщения, ждущие доставки? Недоставленные сообщения могут пропасть. Контакты и история переписок останутся.'],
    ['Erase all private messages, contacts, groups, passcode, messaging keys and sealed packets? Your posting identity and public posts stay.', 'Стереть все личные сообщения, контакты, группы, код-пароль, ключи и запечатанные пакеты? Личность для постов и публичные посты останутся.'],
    ['Create a new identity? This erases your keys, contacts, groups, passcode, private conversations and sealed packets. Saved posts stay, but you lose the ability to withdraw your old posts.', 'Создать новую личность? Ключи, контакты, группы, код-пароль, личные переписки и запечатанные пакеты будут стёрты. Сохранённые посты останутся, но отозвать старые посты будет нельзя.'],
    ['Erase all Undertone data for this site in this browser? This deletes your identity, posts, contacts, groups, private messages, sealed packets, keys, passcode and settings.', 'Стереть все данные звукового режима на этом сайте в этом браузере? Будут удалены личность, посты, контакты, группы, личные сообщения, запечатанные пакеты, ключи, код-пароль и настройки.'],
    ['Withdraw this post? Phones that receive the withdrawal delete its text. Phones that never meet it keep their copy.', 'Отозвать этот пост? Телефоны, получившие отзыв, удалят его текст. Телефоны, до которых отзыв не дойдёт, сохранят копию.'],
    ['Remove this contact and your conversation with them? To write to them again you would need to meet and add them again.', 'Удалить контакт и переписку с ним? Чтобы снова написать, придётся встретиться и добавить контакт заново.'],
    ['Leave this group? You will stop reading its messages on this phone.', 'Выйти из группы? Сообщения группы перестанут приходить на этот телефон.'],
    ['Turn off the passcode? Private messages will be stored unencrypted on this phone.', 'Отключить код-пароль? Личные сообщения будут храниться на телефоне без шифрования.'],
    ['Undertone adjusts frequencies already in the music from about 280 Hz to 7.9 kHz. You may hear changes in tone. Each repeat carries different error correction so the receiver can combine weak copies. The changes are detectable. There’s no added ringtone or ultrasonic signal.',
      'Звуковой режим меняет частоты, которые уже есть в музыке, примерно от 280 Гц до 7,9 кГц. Изменения тембра могут быть слышны. Каждый повтор несёт свою коррекцию ошибок, чтобы приёмник мог сложить слабые копии. Изменения можно обнаружить. Ни мелодии, ни ультразвука не добавляется.'],
    ['For more range, use a song long enough for several copies. Steady vocals and percussion work best. Sparse tracks, loud rooms and lossy audio conversion can make the message unreadable. Use v23.4 or later on both devices. To get the extra protection on an old track, encode the original song again.',
      'Для большей дальности берите песню, в которую поместится несколько копий. Лучше всего подходят ровный вокал и ударные. Редкая музыка, шумные помещения и сжатие с потерями могут сделать сообщение нечитаемым. Нужна v23.4 или новее на обоих устройствах. Чтобы получить дополнительную защиту для старой записи, вшейте сообщение в оригинал заново.'],
    ['Only the chosen device or group can read the message. Music messages stay out of the normal relay queue. Encoding does not play, upload or send anything. Opening this page leaves the live exchange.',
      'Прочитать сообщение сможет только выбранное устройство или группа. Музыкальные сообщения не попадают в обычную очередь пересылки. При вшивании ничего не проигрывается, не загружается и не отправляется. Открытие этой страницы выходит из живого обмена.'],
    ['Open this page on both devices. Turn on the receiver first. Start at a comfortable volume on the sender. Some speakers may hiss.', 'Откройте эту страницу на обоих устройствах. Сначала включите приёмник. На отправителе начните с комфортной громкости. Некоторые динамики могут шипеть.'],
    ['Keep both devices still during a signal. Each set of copies counts as one signal. Step back, set the new distance, wait again. Go on until fewer than half arrive.', 'Не двигайте устройства во время сигнала. Набор копий считается одним сигналом. Отойдите, укажите новое расстояние, снова подождите. Продолжайте, пока не будет доходить меньше половины.'],
    [' · encoded in a song', ' · вшито в песню'], [' · received in a song', ' · получено в песне'], [' · encrypted', ' · зашифровано'],
    [' · key not received yet', ' · ключ ещё не получен'], [' · vouched for by ', ' · поручились: '], [' deferred for background sync', ' отложено до фоновой синхронизации'],
    [' · waiting to send:', ' · ждут отправки:'], ['withdrawn by the author', 'отозван автором'], ['text not on this device', 'текста нет на этом устройстве'], [' · expired', ' · срок истёк'],
    ['Adaptive range · ', 'Адаптивная дальность · '], ['Single copy · ', 'Одна копия · '], [' · set complete', ' · серия завершена'], [' · last one ', ' · последний '],
    [' · nothing heard for 3 minutes: is the other device still sending?', ' · 3 минуты ничего не слышно: другое устройство ещё отправляет?'],
    ['(distance set on the other device)', '(расстояние задано на другом устройстве)'], ['heard but unreadable', 'услышано, но не прочитано'], ['recovered by combining', 'собрано из копий'],
    ['Stay at each distance for at least 10 signals.', 'Оставайтесь на каждом расстоянии минимум 10 сигналов.'],
    ['Retrying individual pieces in the ringtone', 'Повторяю отдельные части мелодией'], ['Using ggwave for unconfirmed pieces', 'Неподтверждённые части отправляю через ggwave'],
    ['Retrying the encrypted message at the regular speed', 'Повторяю зашифрованное сообщение на обычной скорости'], ['Retrying unconfirmed pieces at C32', 'Повторяю неподтверждённые части через C32'],
    ['Stay still. Each set of', 'Не двигайтесь. Каждый набор из'], ['copies counts once.', 'копий считается один раз.'],
    // confirmation dialogs, exactly as Undertone words them
    ['Create a new identity? This erases your keys, contacts, groups, passcode, private conversations and sealed packets. Saved posts stay, but you lose the ability to withdraw old posts.',
      'Создать новую личность? Ключи, контакты, группы, код-пароль, личные переписки и запечатанные пакеты будут стёрты. Сохранённые посты останутся, но отозвать старые посты будет нельзя.'],
    ['You will get a new identity and cannot withdraw old posts.', 'Будет создана новая личность, а отозвать старые посты будет нельзя.'],
    // errors that can reach the screen (microphone, decoder, music messages, sealed messages)
    ['Microphone startup timed out.', 'Микрофон не успел запуститься.'], ['Audio startup failed.', 'Не удалось запустить звук.'],
    ['Open over HTTPS or localhost in a browser with microphone support.', 'Откройте сайт по HTTPS в браузере с поддержкой микрофона.'],
    ['No live microphone.', 'Нет работающего микрофона.'], ['Microphone disconnected.', 'Микрофон отключился.'], ['Could not start decoder.', 'Не удалось запустить декодер.'],
    ['The audio decoder stopped. Try again.', 'Декодер звука остановился. Попробуйте ещё раз.'], ['The audio decoder stopped responding.', 'Декодер звука перестал отвечать.'],
    ['Wait for the current signal to finish.', 'Дождитесь окончания текущего сигнала.'], ['Microphone unavailable.', 'Микрофон недоступен.'],
    ['Microphone processing stopped.', 'Обработка звука с микрофона остановилась.'], ['Try listening again.', 'Попробуйте послушать ещё раз.'],
    ['No microphone audio. Check the input device and try listening again.', 'С микрофона не идёт звук. Проверьте устройство ввода и попробуйте послушать ещё раз.'],
    ['Messages changed in another tab. Reload this page to continue.', 'Сообщения изменились в другой вкладке. Перезагрузите страницу, чтобы продолжить.'],
    ['Storage is full. Free some space and reload to save messages.', 'Память заполнена. Освободите место и перезагрузите страницу, чтобы сохранять сообщения.'],
    ['Select an audio file up to 80 MB.', 'Выберите аудиофайл размером до 80 МБ.'], ['Couldn’t open this file. Try an unprotected MP3 or WAV.', 'Не удалось открыть файл. Попробуйте MP3 или WAV без защиты.'],
    ['Choose a mono or stereo recording up to 6 minutes long.', 'Выберите моно- или стереозапись длиной до 6 минут.'],
    ['The shortest message needs about 11 seconds of music.', 'Самому короткому сообщению нужно около 11 секунд музыки.'],
    ['No complete message found. Try the original encoded WAV.', 'Целое сообщение не найдено. Попробуйте исходный WAV с сообщением.'],
    ['This message has expired.', 'Срок этого сообщения истёк.'], ['This message is already in Messages.', 'Это сообщение уже есть в «Сообщениях».'],
    ['Message received. This browser couldn’t open it. Check that the sender chose your paired contact or group. A private test only opens in the original browser.',
      'Сообщение получено, но этот браузер не смог его открыть. Проверьте, что отправитель выбрал ваш контакт или группу. Личная проверка открывается только в исходном браузере.'],
    ['Invalid audio samples.', 'Неверные аудиоданные.'], ['Unsupported message size.', 'Неподдерживаемый размер сообщения.'],
    ['The message didn’t survive this recording. Try a fuller section with steady music or another track.', 'Сообщение не сохранилось в этой записи. Возьмите более насыщенный фрагмент с ровной музыкой или другой трек.'],
    ['Messages changed. Try again.', 'Сообщения изменились. Попробуйте ещё раз.'], ['Unlock Messages first.', 'Сначала разблокируйте «Сообщения».'],
    ['Enter a message.', 'Введите сообщение.'], ['Invalid message lifetime.', 'Неверный срок жизни сообщения.'], ['Message too long.', 'Сообщение слишком длинное.'],
    ['Unlock again to continue.', 'Разблокируйте ещё раз, чтобы продолжить.'], ['Choose a contact or group.', 'Выберите контакт или группу.'],
    ['Messages or the recipient changed. Encode again.', 'Сообщения или получатель изменились. Вшейте сообщение заново.'],
    ['Message expired. Encode again.', 'Срок сообщения истёк. Вшейте его заново.'],
  ];
  /** Default names Undertone gives (Device 1a2b) after «от»: «от устройства 1a2b». Names people chose stay as they are. */
  const nm = x => x.replace(/^(Device|Phone|Group) ([0-9a-f]{4})$/, (m, k, id) => ({ Device: 'устройства', Phone: 'телефона', Group: 'группы' })[k] + ' ' + id);
  /** Status lines made of pieces joined by " · " (range test, contact details): each piece on its own. */
  const BITS = [
    [/^(\d+) recovered by combining$/, '$1 собрано из копий'], [/^signal (-?\d+) dB$/, 'сигнал $1 дБ'], [/^(\d+) heard but unreadable$/, '$1 услышано, но не прочитано'],
    [/^last one (\d+) s ago$/, 'последний $1 с назад'], [/^(\d+) combined$/, 'собрано из копий: $1'], [/^([\d.]+) m$/, (m, x) => comma(x) + ' м'],
    [/^vouched for by (.+)$/, 'поручились: $1'], [/^not set$/, 'расстояние не задано'],
    [/^quiet$/, 'тихий диапазон'], [/^packed$/, 'упакованный'], [/^full$/, 'полный размер'],
  ];
  const bits = s => s.split(' · ').map(p => {
    const k = p.trim();
    if (!k) return p;
    for (const [re, rep] of BITS) if (re.test(k)) return p.replace(k, k.replace(re, rep));
    const known = SPEED[k] || T[k];
    return known ? p.replace(k, known) : tr(p);
  }).join(' · ');

  // Whole texts with numbers or names.
  const RX = [
    [/^(Mic off|Sending|Receiving|Listening)(?: · (\d+) nearby)?$/, (m, s, n) => STATE[s] + (n ? ' · рядом: ' + n : '')],
    [/^Step (\d) of (\d) · (.+)$/, (m, a, b, c) => `Шаг ${a} из ${b} · ${tr(c)}`],
    [/^(\d+) of (\d+) parts sent$/, 'Отправлено частей: $1 из $2'],
    [/^(\d+) members$/, (m, n) => n + ' ' + pl(n, 'участник', 'участника', 'участников')],
    [/^(\d+) members · every message signed$/, (m, n) => n + ' ' + pl(n, 'участник', 'участника', 'участников') + ' · каждое сообщение подписано'],
    [/^Check code (.+)$/, 'Код проверки $1'],
    [/^(\d+) phones? heard in the last minute and a half$/, 'Слышно телефонов за последние полторы минуты: $1'],
    [/^(\d+) frames? waiting to go out$/, 'Кадров ждут отправки: $1'],
    [/^New messages first · background sync resumes in (\d+) s$/, 'Сначала новые сообщения · фоновая синхронизация через $1 с'],
    [/^v([\d.]+) · sent (\d+) · received (\d+) · unreadable (\d+)$/, 'v$1 · отправлено $2 · принято $3 · непрочитано $4'],
    [/^(\d+) KB of posts · (\d+) sealed messages?( \((\d+) KB, including relays\))?$/, (m, kb, n, x, kb2) =>
      `${kb} КБ постов · ${n} ${pl(n, 'запечатанное сообщение', 'запечатанных сообщения', 'запечатанных сообщений')}` + (x ? ` (${kb2} КБ с пересылками)` : '')],
    [/^(\d+) of (\d+) entries stored(.*)$/, (m, a, b, rest) => `Сохранено записей: ${a} из ${b}` + bits(rest)],
    [/^Receiving a sealed message: (\d+) of (\d+) pieces\.$/, 'Принимаю запечатанное сообщение: $1 из $2 частей.'],
    [/^Receiving a post from (.+): (\d+) of (\d+) pieces\.$/, (m, n, a, b) => `Принимаю пост от ${nm(n)}: ${a} из ${b} частей.`],
    [/^Received a post from (.+) ✓$/, (m, n) => `Получен пост от ${nm(n)} ✓`],
    [/^Received (\S+) · (\d+) pieces$/, 'Принято $1 · частей: $2'],
    [/^Waiting for an? (\S+) receipt$/, 'Жду подтверждения $1'],
    [/^Sending ×(\d+) · (\d+) s left$/, 'Передача ×$1 · осталось $2 с'],
    [/^Receiving copy (\d+) of (\d+)$/, 'Приём копии $1 из $2'],
    [/^Long range ×(\d+)$/, 'Дальний режим ×$1'],
    [/^(Strong|Quiet|Audible) band jammed(?:: moving to the (Strong|Quiet|Audible) band)?$/, (m, a, b) => `Диапазон «${BAND[a]}» заглушён` + (b ? ` — перехожу в «${BAND[b]}»` : '')],
    // range test page
    [/^Sending signal (\d+)(?: of (\d+))?(.*)$/, (m, a, b, rest) => `Отправляю сигнал ${a}` + (b ? ` из ${b}` : '') + bits(rest)],
    [/^Sent (\d+) signals?(.*)$/, (m, n, rest) => `Отправлено сигналов: ${n}` + bits(rest)],
    [/^(\d+) of (\d+) signals? arrived(?: at ([\d.]+) m)?( \(distance set on the other device\))?(.*)$/, (m, a, b, at, other, rest) =>
      `Дошло ${a} из ${b} ${pl(b, 'сигнала', 'сигналов', 'сигналов')}` + (at ? ` на ${comma(at)} м` : '') + (other ? ' (расстояние задано на другом устройстве)' : '') + bits(rest)],
    [/^(\d+) B delivered · ≈ ([\d.]+) B\/s including pauses$/, (m, a, b) => `Доставлено ${a} Б · ≈ ${comma(b)} Б/с с учётом пауз`],
    [/^(\d+) of (\d+)((?: · \d+ combined)?)$/, (m, a, b, rest) => `${a} из ${b}` + bits(rest)],
    [/^[^·]+(?: · (?:quiet|packed|full))+$/, m => bits(m)],
    [/^([\d.]+) m$/, (m, x) => comma(x) + ' м'],
    // music page
    [/^Save encoded WAV · ([\d.]+) MB$/, (m, x) => `Сохранить WAV с сообщением · ${comma(x)} МБ`],
    [/^First copy at (\d+:\d\d) · ([\d.]+) s each · (\d+) cop(?:y|ies)(?: \+ ([\d.]+) s of extra error correction)?$/, (m, at, d, n, x) =>
      `Первая копия на ${at} · по ${comma(d)} с · ${n} ${pl(n, 'копия', 'копии', 'копий')}` + (x ? ` + ${comma(x)} с дополнительной коррекции ошибок` : '')],
    [/^Phone · ([0-9a-f]{4})$/, 'Телефон · $1'],
    [/^Sending (.+)$/, (m, x) => 'Отправляю ' + tr(x)],
    [/^Speed (.+?), about ([\d.]+) bytes per second · (fixed speed|speed)(, fixed band| and band chosen automatically)(?: · the other phone asked for the (\w+) band)?$/, (m, sp, r, s, b, other) =>
      `Скорость «${SPEED[sp] || sp}», около ${comma(r)} байт/с · ` +
      (s === 'speed' ? (b === ', fixed band' ? 'скорость автоматически, диапазон фиксирован' : 'скорость и диапазон выбираются автоматически')
        : (b === ', fixed band' ? 'скорость и диапазон фиксированы' : 'скорость фиксирована, диапазон выбирается автоматически')) +
      (other ? ` · другой телефон попросил ${BAND[other] ? BAND[other].toLowerCase() : other} диапазон` : '')],
    [/^Keep both devices still\. A full piece takes about ([\d.]+) s(.*)$/, (m, s, rest) => `Держите устройства неподвижно. Полная часть занимает около ${comma(s)} с` + tr(rest)],
    [/^(Strong|Quiet|Audible)(?: and (Strong|Quiet|Audible))? bands? (?:is|are) being jammed\.$/, (m, a, b) => b ? `Заглушены диапазоны: ${BAND[a]} и ${BAND[b]}.` : `Диапазон «${BAND[a]}» заглушён.`],
    [/^Undertone has moved to the (\w+) band\.$/, (m, b) => `Звуковой режим перешёл в диапазон «${BAND[b] || b}».`],
    [/^Highest so far: (-?\d+) \(a relative scale: compare readings on this phone only\)$/, 'Максимум: $1 (условная шкала: сравнивайте показания только этого телефона)'],
    [/^Link copied: (.+)$/, 'Ссылка скопирована: $1'],
    [/^Too long: (\d+) bytes, at most (\d+)\.$/, 'Слишком длинно: $1 байт, максимум $2.'],
    [/^Retrying automatically\. Check media volume and use (\w+) on both devices\.$/, (m, md) => `Повторяю автоматически. Проверьте громкость и используйте режим «${MODE[md] || md}» на обоих устройствах.`],
    [/^Replying to (.+) ·$/, 'Ответ для $1 ·'],
    [/^Disputed by (.+)$/, 'Оспаривают: $1'],
    [/^Device ([0-9a-f]{4})$/, 'Устройство $1'],
    [/^Phone ([0-9a-f]{4})$/, 'Телефон $1'],
    [/^Group ([0-9a-f]{4})$/, 'Группа $1'],
    [/^Needs ([\d.]+) s$/, (m, s) => `Нужно ${comma(s)} с`],
    [/^(\d+) \/ (\d+) bytes$/, '$1 / $2 байт'],
    [/^Room for up to (\d+) copies\. Play at least two for better range\.$/, 'Помещается до $1 копий. Для лучшей дальности проиграйте хотя бы две.'],
    [/^For better range, use at least (\d+) seconds of music so two copies fit\.$/, 'Для лучшей дальности возьмите хотя бы $1 с музыки, чтобы поместились две копии.'],
    [/^Keep playing for about (\d+) seconds\.$/, 'Продолжайте играть ещё около $1 с.'],
    [/^Combining (\d+) partial copies$/, 'Складываю неполные копии: $1'],
    [/^One signal takes ([\d.]+) s, so 10 signals take about (\d+) s\.$/, (m, a, b) => `Один сигнал занимает ${comma(a)} с, 10 сигналов — около ${b} с.`],
    [/^100 useful bytes in ([\d.]+) s of sound\. Allow about (\d+) s for 10 signals with pauses\. Keep both devices still\.$/, (m, a, b) => `100 полезных байт за ${comma(a)} с звука. На 10 сигналов с паузами нужно около ${b} с. Держите устройства неподвижно.`],
    [/^(\d+) signals? arrived(.*)$/, (m, n, rest) => `Дошло сигналов: ${n}` + bits(rest)],
    [/^change weekly\. Your current key was created (today|yesterday|(\d+) days ago)\. (.+)$/, (m, when, d, rest) =>
      'меняются каждую неделю. Текущий ключ создан ' + (when === 'today' ? 'сегодня' : when === 'yesterday' ? 'вчера' : d + ' ' + pl(d, 'день', 'дня', 'дней') + ' назад') + '. ' + tr(rest)],
  ];
  // Pieces with numbers inside longer texts.
  const RXP = [
    [/ · group$/g, ' · группа'],
    [/Received (\d+) \((\d+) fast, (\d+) recovered by combining\)\. Unreadable (\d+)\./g, 'Принято $1 (быстрых $2, собрано из копий $3). Непрочитано $4.'],
    // status of data bursts inside the long "speed" line
    [/\bSending (\S+ · \d+\/\d+)/g, 'Отправляю $1'], [/\bReceived (\S+) · (\d+) pieces\b/g, 'Принято $1 · частей: $2'],
    [/\b(\d+) packets? confirmed\b/g, (m, n) => `подтверждено пакетов: ${n}`], [/\bWaiting for an? (\S+) receipt\b/g, 'Жду подтверждения $1'],
    // what a text costs in air time (feed and private messages)
    [/^(\d+) \/ (\d+) · too long$/g, '$1 / $2 · слишком длинно'], [/^(\d+) \/ (\d+) · ~([\d.]+) s audio$/g, (m, a, b, s) => `${a} / ${b} · ~${comma(s)} с звука`],
    [/^Too long: (\d+) of (\d+) bytes$/g, 'Слишком длинно: $1 из $2 байт'],
    [/^(\d+) B sealed( · saved (\d+) B)? · ~([\d.]+) s of data audio$/g, (m, a, x, s, t) => `${a} Б в конверте` + (x ? ` · сэкономлено ${s} Б` : '') + ` · ~${comma(t)} с звука`],
    [/One signal takes ([\d.]+) s, so 10 signals take about (\d+) s\./g, (m, a, b) => `Один сигнал занимает ${comma(a)} с, 10 сигналов — около ${b} с.`],
    [/Timed out (waiting for microphone access|starting audio|preparing the decoder|waiting for microphone audio)\./g, (m, st) => STAGE[st]],
    [/\bjust now\b/g, 'только что'], [/ · gone in (\d+) min\b/g, ' · исчезнет через $1 мин'], [/ · gone in (\d+) h\b/g, ' · исчезнет через $1 ч'],
    [/ · gone in (\d+) days\b/g, (m, n) => ` · исчезнет через ${n} ${pl(n, 'день', 'дня', 'дней')}`],
    [/^(\d+) min( · |$)/g, '$1 мин$2'], [/^(\d+) h( · |$)/g, '$1 ч$2'],
    [/(\d+(?:\.\d+)?)(–\d+(?:\.\d+)?)? kHz/g, (m, a, b) => comma(a + (b || '')) + ' кГц'], [/(\d+) Hz\b/g, '$1 Гц'],
    [/(\d) B\/s\b/g, '$1 Б/с'], [/\buseful B\/s\b/g, 'полезных Б/с'],
  ];

  // ---------- translating one text ----------
  // Long sentences first (before numbers are reformatted), then the number patterns, then short pieces.
  const PHS = PH.slice().sort((a, b) => b[0].length - a[0].length);
  const LONG = PHS.filter(p => p[0].length >= 40), SHORT = PHS.filter(p => p[0].length < 40);
  function tr(s, nav) {
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s);
    const core = m[2];
    if (!core || !/[A-Za-z]/.test(core)) return s;
    let out = nav && NAV[core] || T[core];
    if (out === undefined) for (const [re, rep] of RX) { if (re.test(core)) { out = core.replace(re, rep); break; } }
    if (out === undefined) {
      let x = core;
      for (const [en, r] of LONG) if (x.includes(en)) x = x.split(en).join(r);
      for (const [re, rep] of RXP) x = x.replace(re, rep);
      for (const [en, r] of SHORT) if (x.includes(en)) x = x.split(en).join(r);
      if (x !== core) out = x;
    }
    return out === undefined ? s : m[1] + out + m[3];
  }

  /** Sound mode is part of Vzhooh: "Undertone" in interface text becomes "sound mode" (Russian texts say «Звук» already). */
  const unbrand = s => s.indexOf('Undertone') < 0 ? s : s.replace(/(^|[.!?]\s+)Undertone\b/g, '$1Sound mode').replace(/\bUndertone\b/g, 'sound mode');
  /** Interface text in the current language. */
  const unbrandRu = s => s.indexOf('Undertone') < 0 ? s : s.replace(/(^|[.!?]\s+)Undertone\b/g, '$1Звуковой режим').replace(/\bUndertone\b/g, 'звуковой режим');
  const tx = (s, nav) => ru ? unbrandRu(tr(s, nav)) : unbrand(s);

  // ---------- applying it to the page ----------
  const ATTRS = ['placeholder', 'title', 'aria-label', 'alt', 'aria-valuetext'];
  const SKIP = 'script,style,textarea,code,.mono,#log,.digits,[contenteditable],.post .body,.av,#me';
  // Elements whose own text is written by people (their children may still be interface text).
  const OWN = '.bub,.convo .nm,.pv,.from,[data-author],.found strong,#myname,label.pick';
  const USER = { 'Unnamed device': 'Устройство без имени', 'New group': 'Новая группа', 'Added in person · say hello': 'Добавлен при встрече · поздоровайтесь' };
  const ORIG = new WeakMap(), DONE = new WeakMap(), AORIG = new WeakMap();

  function textFor(n) {
    const el = n.parentElement;
    if (!el || el.closest(SKIP)) return null;
    const d = n.data;
    if (el.matches(OWN)) {   // only a few interface words are allowed here
      if (!ru) return null;
      const k = d.trim();
      if (USER[k]) return d.replace(k, USER[k]);
      if (/^(Device|Phone|Group) [0-9a-f]{4}$/.test(k)) return d.replace(k, tr(k));
      if (el.matches('.pv') && d.startsWith('You: ')) return 'Вы: ' + d.slice(5);
      return null;
    }
    if (el.closest('.vzcredit')) return ru ? tr(d) : null;     // the credit keeps Undertone's name
    return tx(d, !!el.closest('nav'));
  }
  function fixText(n) {
    if (DONE.get(n) === n.data || !/[A-Za-z]/.test(n.data)) return;
    const out = textFor(n);
    if (out != null && out !== n.data) { ORIG.set(n, n.data); DONE.set(n, out); n.data = out; }
  }
  function fixAttr(el, a) {
    const v = el.getAttribute(a);
    if (!v || !/[A-Za-z]/.test(v) || el.closest('script,style')) return;
    const mem = AORIG.get(el) || {};
    if (mem[a] && mem[a].out === v) return;
    const out = el.closest('.vzcredit') ? (ru ? tr(v) : v) : tx(v);
    if (out !== v) { mem[a] = { orig: v, out }; AORIG.set(el, mem); el.setAttribute(a, out); }
  }
  function fixTree(root) {
    if (root.nodeType === 3) { fixText(root); return; }
    if (root.nodeType !== 1) return;
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let n = w.currentNode; n; n = w.nextNode()) {
      if (n.nodeType === 3) fixText(n);
      else for (const a of ATTRS) if (n.hasAttribute(a)) fixAttr(n, a);
    }
  }
  function restore() {
    const w = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let n = w.currentNode; n; n = w.nextNode()) {
      if (n.nodeType === 3) { if (DONE.get(n) === n.data) { n.data = ORIG.get(n); DONE.delete(n); } }
      else { const mem = AORIG.get(n); if (mem) { for (const a of Object.keys(mem)) if (n.getAttribute(a) === mem[a].out) n.setAttribute(a, mem[a].orig); AORIG.delete(n); } }
    }
  }
  new MutationObserver(recs => {
    for (const r of recs) {
      if (r.type === 'characterData') fixText(r.target);
      else if (r.type === 'attributes') fixAttr(r.target, r.attributeName);
      else for (const n of r.addedNodes) fixTree(n);
    }
  }).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });

  // Dialogs (confirm / alert / prompt) carry English text too: each line on its own.
  const dlg = name => { const f = window[name]; window[name] = function (msg, ...rest) { return f.call(window, msg == null ? msg : String(msg).split('\n').map(l => tx(l)).join('\n'), ...rest); }; };
  ['confirm', 'alert', 'prompt'].forEach(dlg);

  function setLang(l) {
    const r = l === 'ru';
    document.documentElement.lang = r ? 'ru' : 'en';
    if (r !== ru) { ru = r; restore(); }      // back to Undertone's own text, then into the new language
    fixTree(document.documentElement);
  }
  window.VZ_LANG = { get: () => (ru ? 'ru' : 'en'), set: setLang, tr: s => tr(s) };
  addEventListener('storage', e => { if (e.key === 'vz.lang' || e.key === null) setLang(wanted()); });
  document.documentElement.lang = ru ? 'ru' : 'en';
  const all = () => fixTree(document.documentElement);
  document.addEventListener('DOMContentLoaded', all);
  addEventListener('load', all);
})();
