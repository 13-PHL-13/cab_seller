import { useRef, useState, type ReactNode } from "react";
import { ArrowRight, BarChart3, Boxes, CalendarClock, Image, MessagesSquare, Users } from "lucide-react";
import { BrandLogo } from "@/components/Logo";
import { formatMoney } from "@/lib/format";
import "./public-cabinet-landing.css";

const features = [
  { title: "Продажи и финансы", icon: BarChart3, description: "Сравнивайте заказы, выручку и расходы по магазинам. Смотрите начисления, возвраты и выплаты площадок." },
  { title: "Реклама по расписанию", icon: CalendarClock, description: "Смотрите, в какие дни и часы заказывают товары кампании. Настраивайте расписание и проверяйте фактические переключения в журнале." },
  { title: "Тест главного фото", icon: Image, description: "Сравнивайте число заказанных штук в подтверждённые интервалы показа двух вариантов главного фото на Ozon и ВБ." },
  { title: "Товары, цены и остатки", icon: Boxes, description: "Открывайте карточки подключённых магазинов, меняйте цены продавца и следите за остатками и минимальными ценами." },
  { title: "Отзывы и чаты", icon: MessagesSquare, description: "Читайте отзывы и сообщения покупателей. Для отзывов с оценкой 5 на ВБ можно настроить автоответы." },
  { title: "Доступ и поручения", icon: Users, description: "Приглашайте сотрудников, выдавайте доступ к нужным разделам и ставьте поручения прямо из кабинета." },
];

const leadOptions = [
  { minutes: 0, label: "Вовремя", start: "08:00" },
  { minutes: 15, label: "За 15 мин", start: "07:45" },
  { minutes: 30, label: "За 30 мин", start: "07:30" },
  { minutes: 45, label: "За 45 мин", start: "07:15" },
];
const exampleReports = {
  ozon: { name: "Ozon", revenue: 100_000, commission: 35_000, delivery: 15_000, advertising: 20_000, cost: 40_000 },
  wb: { name: "Wildberries", revenue: 100_000, commission: 30_000, delivery: 20_000, advertising: 15_000, cost: 30_000 },
};

function SchedulePreview() {
  const [lead, setLead] = useState(leadOptions[2]);

  return (
    <section className="landing-schedule" aria-labelledby="landing-schedule-title">
      <header className="landing-schedule-head">
        <div>
          <p>Пример · время Москвы</p>
          <h2 id="landing-schedule-title">Расписание рекламы</h2>
        </div>
        <CalendarClock size={24} aria-hidden="true" />
      </header>
      <div className="landing-schedule-controls" role="group" aria-label="Когда запустить рекламу">
        {leadOptions.map(option => (
          <button key={option.minutes} type="button" aria-pressed={option.minutes === lead.minutes} onClick={() => setLead(option)}>
            {option.label}
          </button>
        ))}
      </div>
      <div className="landing-schedule-track">
        <div className="landing-schedule-slots" aria-label="Выбранные часы с 08:00 до 11:00">
          <span>08–09</span><span>09–10</span><span>10–11</span>
        </div>
      </div>
      <dl className="landing-schedule-summary" aria-live="polite">
        <div><dt>Запуск</dt><dd>{lead.start}</dd></div>
        <div><dt>Пауза</dt><dd>11:00</dd></div>
      </dl>
      <p className="landing-schedule-note">Один запуск на все три часа.</p>
    </section>
  );
}

export function PublicCabinetLanding({ authForm, authBusy, openForm }: {
  authForm: ReactNode;
  authBusy: boolean;
  openForm: (mode: "login" | "register") => void;
}) {
  const [platform, setPlatform] = useState<keyof typeof exampleReports>(() =>
    localStorage.getItem("navigator-first-marketplace") === "wb" ? "wb" : "ozon");
  const example = exampleReports[platform];
  const expenses = example.commission + example.delivery + example.advertising;
  const result = example.revenue - expenses - example.cost;
  const reportRef = useRef<HTMLElement>(null);
  return (
    <main className="cabinet-landing">
      <header className="landing-wrap landing-nav">
        <a href="/" className="landing-brand"><BrandLogo width={218} /></a>
        <nav aria-label="Главная страница">
          <a href="#cabinet-examples">Примеры</a>
          <a href="#cabinet-features">Возможности</a>
          <a href="#cabinet-connect">Как подключиться</a>
        </nav>
        <button type="button" className="landing-sign-in" aria-controls="cabinet-auth" disabled={authBusy} onClick={() => openForm("login")}>Войти</button>
      </header>
      <div className="landing-wrap">
        <section className="cabinet-landing-hero" aria-labelledby="landing-hero-title">
          <div className="landing-hero-copy">
            <h1 id="landing-hero-title">Продажи Ozon и ВБ в одном кабинете</h1>
            <p>Проверьте, что осталось после расходов, следите за запасами и управляйте рекламой по расписанию.</p>
            <div className="landing-hero-actions">
              <button type="button" aria-controls="cabinet-auth" disabled={authBusy} onClick={() => {
                localStorage.setItem("navigator-first-marketplace", platform);
                openForm("register");
              }}>
                Создать аккаунт <ArrowRight size={18} aria-hidden="true" />
              </button>
              <a href="#cabinet-report" onClick={() => {
                performance.mark("navigator-demo-open");
                reportRef.current?.focus({ preventScroll: true });
              }}>Посмотреть пример отчёта</a>
              <a href="#cabinet-features">Посмотреть возможности</a>
            </div>
            <p className="landing-availability">Для подключения магазина понадобится API-ключ. Отчёты появятся после первой загрузки данных.</p>
          </div>
        </section>
        <section className="landing-examples" id="cabinet-examples" aria-labelledby="landing-examples-title">
          <h2 id="landing-examples-title">Примеры работы в кабинете</h2>
          <p className="landing-availability">В примерах используются учебные данные.</p>
          <div className="landing-example-grid">
            <section className="landing-report-example" id="cabinet-report" ref={reportRef} tabIndex={-1} aria-labelledby="landing-report-title">
              <h2 id="landing-report-title">Финансовая сводка на учебных данных</h2>
              <p className="landing-report-result" aria-live="polite" data-negative={result < 0}>
                <strong>Результат · {formatMoney(result)}</strong>{result < 0 && " · расходы выше выручки"}
              </p>
              <div className="landing-schedule-controls" role="group" aria-label="Площадка учебного отчёта">
                {(Object.keys(exampleReports) as Array<keyof typeof exampleReports>).map(item =>
                  <button type="button" key={item} aria-pressed={item === platform} onClick={() => {
                    setPlatform(item);
                    localStorage.setItem("navigator-first-marketplace", item);
                  }}>{exampleReports[item].name}</button>)}
              </div>
              <dl className="landing-schedule-summary">
                <div><dt>Выручка</dt><dd>{formatMoney(example.revenue)}</dd></div>
                <div><dt>Расходы с себестоимостью</dt><dd>{formatMoney(expenses + example.cost)}</dd></div>
              </dl>
              <p>По примеру видно, сколько остаётся от выручки после комиссий, доставки, рекламы и себестоимости.</p>
              <details>
                <summary>Открыть расходы</summary>
                <dl className="landing-schedule-summary">
                  <div><dt>Комиссия площадки</dt><dd>{formatMoney(example.commission)}</dd></div>
                  <div><dt>Доставка</dt><dd>{formatMoney(example.delivery)}</dd></div>
                  <div><dt>Реклама</dt><dd>{formatMoney(example.advertising)}</dd></div>
                  <div><dt>Себестоимость</dt><dd>{formatMoney(example.cost)}</dd></div>
                </dl>
                <p>В кабинете выручка и доступные начисления берутся из данных подключённого магазина. Себестоимость добавляет продавец.</p>
              </details>
            </section>
            <SchedulePreview />
            <section className="landing-report-example">
              <h2>Заказы всех магазинов</h2>
              <dl className="landing-schedule-summary">
                <div><dt>Общий итог за 14 дней</dt><dd>126 шт.</dd></div>
                <div><dt>К предыдущим 14 дням</dt><dd>+12,5%</dd></div>
              </dl>
              <ul className="landing-example-list"><li>Ozon <strong>74 шт.</strong></li><li>ВБ <strong>52 шт.</strong></li></ul>
              <p>Начните с общей динамики и откройте график нужного магазина.</p>
            </section>
            <section className="landing-report-example">
              <h2>Поручения из отчётов</h2>
              <p><strong>Проверить расходы на доставку</strong></p>
              <dl className="landing-schedule-summary">
                <div><dt>Исполнитель</dt><dd>Менеджер магазина</dd></div>
                <div><dt>Статус</dt><dd>В работе</dd></div>
              </dl>
              <p>К поручению прикрепляется ссылка на отчёт. Исполнитель может сразу открыть цифры и ответить в задаче.</p>
            </section>
          </div>
        </section>
        <section className="landing-features" id="cabinet-features" aria-labelledby="landing-features-title">
          <h2 id="landing-features-title">Что можно делать в кабинете</h2>
          <div className="landing-feature-grid">
            {features.map(({ title, icon: Icon, description }) => (
              <article key={title}>
                <Icon size={24} strokeWidth={1.75} aria-hidden="true" />
                <h3>{title}</h3>
                <p>{description}</p>
              </article>
            ))}
          </div>
          <p className="landing-availability">Расписание доступно для кампаний, которые площадка позволяет запускать и останавливать через API.</p>
        </section>
        <section className="landing-connect" id="cabinet-connect" aria-labelledby="landing-connect-title">
          <div>
            <h2 id="landing-connect-title">Как подключить магазин</h2>
            <ol>
              <li>Создайте аккаунт и подтвердите почту.</li>
              <li>Добавьте магазин в разделе «Подключения API».</li>
              <li>Откройте дашборд после первой загрузки данных.</li>
            </ol>
          </div>
          {authForm}
        </section>
      </div>
    </main>
  );
}
