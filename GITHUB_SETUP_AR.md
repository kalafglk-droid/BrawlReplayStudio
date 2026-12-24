# إعداد مستودع التطبيق والتحديثات

## لماذا مستودع التطبيق عام؟

زر التحديث يقرأ أحدث GitHub Release من دون تسجيل دخول أو رمز وصول. لذلك يجب أن يكون **مستودع التطبيق عاماً (Public)**. لا تضع ملفات Replay أو بياناتك الشخصية فيه. ملف `.gitignore` يستثني ملفات `.replay` و`.mp4` ومجلدات العينات تلقائياً.

إذا أردت إبقاء الشيفرة خاصة، لا تستخدم هذا المسار كما هو؛ يلزم خادم تحديث خاص ومصادقة آمنة خارج التطبيق. لا تضع Personal Access Token داخل البرنامج.

## إنشاء المستودع لأول مرة

1. في GitHub في حساب `kalafglk-droid` أنشئ مستودعاً جديداً باسم `BrawlReplayStudio` واختر **Public**. اترك خيار إضافة README و`.gitignore` غير مفعّل حتى يكون المستودع فارغاً.
2. فك ضغط حزمة `BrawlReplayStudio_GitHub_Bootstrap_0.6.0.zip` إلى مجلد عادي.
3. ثبّت Git for Windows إن لم يكن الأمر `git --version` يعمل.
4. شغّل `publish_github.bat`، ثم الصق رابط المستودع المتوقع `https://github.com/kalafglk-droid/BrawlReplayStudio.git`، ويمكنك الضغط Enter لقبول هذا العنوان.
5. سجّل الدخول في نافذة Git Credential Manager عندما يطلب Git ذلك. لا تضع رمزاً أو كلمة مرور في ملفات المشروع.
6. يرفع السكربت الفرع `main` والوسم الأولي `v0.6.0`.
7. افتح تبويب **Actions** في GitHub وانتظر نجاح مهمة `Publish Brawl Replay Studio update`. بعدها افتح **Releases** وتأكد من وجود `BrawlReplayStudio-update.zip` و`SHA256SUMS.txt`.

## ربط زر التحديث

1. شغّل التطبيق `launch_windows.bat`.
2. اضغط **تحديث التطبيق**.
3. في أول مرة العنوان مضبوط مسبقاً على `kalafglk-droid/BrawlReplayStudio`.
4. سيحفظ التطبيق هذا العنوان محلياً. بعد نشر أي تحديث جديد، اضغط الزر نفسه ثم وافق على التثبيت.

في نسخة ZIP التي تعمل عبر `launch_windows.bat`، تُنزّل حزمة ZIP ويُتحقق من SHA-256 ثم تُحفظ نسخة احتياطية قبل استبدال الملفات. أما نسخة EXE المثبتة فتنزّل `BrawlReplayStudio-Setup.exe` من الإصدار الأحدث وتتحقق من SHA-256 ثم تفتح مثبت Windows لإكمال التحديث. لا تُرفع ملفات Replay أثناء التحديث.

## نشر تحديث لاحق

بعد تعديل ملفات المشروع، حدّث `version` في `package.json` إلى رقم جديد، ثم ادفع التعديلات إلى `main`. يمكنك بعدها إما دفع Tag مطابق لرقم الحزمة لتشغيل البناء تلقائياً، أو تشغيل Workflow يدوياً من GitHub Actions وكتابة قيمة `release_tag` مثل `v0.6.2`:

```powershell
git add .
git commit -m "Brawl Replay Studio 0.6.1"
git push origin main
git tag v0.6.1
git push origin v0.6.1
```

سيشغّل GitHub Actions الاختبارات، وينشئ ملف التحديث وبصمته، وينشر Release تلقائياً. يجب أن يطابق رقم `version` في `package.json` رقم الـ Tag. سيحتوي الإصدار على `BrawlReplayStudio-Setup.exe` للتثبيت و`BrawlReplayStudio-update.zip` لنسخة المجلد، إضافة إلى `SHA256SUMS.txt`.

## فصل ملفات Replay

استخدم مستودعاً آخر **خاصاً (Private)** باسم مثل `BrawlReplaySamples`. ارفع ملفات `.replay` هناك فقط. لا تضع الريبلايات في مستودع التطبيق العام. للاطلاع على ملفات هذا المستودع من ChatGPT، يجب أن تكون وصلة GitHub في ChatGPT متصلة ولديها صلاحية قراءة المستودع الخاص.

## حدود النسخة الحالية

- زر التحديث يعمل مع مستودع التطبيق العام وGitHub Releases.
- نسخة ZIP تُحدّث ملفات مجلد المشروع مباشرة بعد إنشاء نسخة احتياطية. نسخة EXE المثبتة تفتح مثبت Windows الجديد بعد التحقق من SHA-256.
- لا تضع GitHub token أو أي سر في `update-config.json` أو داخل التطبيق.
- مستودع Replay الخاص منفصل تماماً عن مستودع تحديث التطبيق.
