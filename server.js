require('dotenv').config();
const express = require('express');
const sql = require('mssql');
const swaggerUi = require('swagger-ui-express');
const swaggerJsdoc = require('swagger-jsdoc');

const app = express();
app.use(express.json());

const PORT = Number(process.env.PORT) || 3000;

const dbConfig = {
  server: process.env.DB_SERVER || 'DESKTOP-CI2GR6R\\SQLEXPRESS',
  port: process.env.DB_PORT ? Number(process.env.DB_PORT) : 1433,
  database: process.env.DB_DATABASE || 'FitnessClub',
  user: process.env.DB_USER || undefined,
  password: process.env.DB_PASSWORD || undefined,
  options: {
    encrypt: process.env.DB_ENCRYPT === 'true',
    trustServerCertificate: process.env.DB_TRUST_SERVER_CERTIFICATE !== 'false'
  }
};

// Якщо використовується Windows Authentication (порожні DB_USER і DB_PASSWORD)
if (!dbConfig.user || !dbConfig.password) {
  dbConfig.authentication = {
    type: 'ntlm',
    options: {
      domain: '',
      userName: '',
      password: ''
    }
  };
}

let poolPromise;
function getPool() {
  if (!poolPromise) {
    poolPromise = sql.connect(dbConfig).catch((err) => {
      poolPromise = null;
      throw err;
    });
  }
  return poolPromise;
}

// Конфігурація Swagger
const swaggerSpec = swaggerJsdoc({
  definition: {
    openapi: '3.0.0',
    info: {
      title: 'FitnessClub REST API (Lab 3)',
      version: '1.0.0',
      description: 'REST API для роботи з БД FitnessClub: пов’язані дані, процедура, скалярна та таблична функції, обробка виключень БД.'
    },
    servers: [{ url: `http://localhost:${PORT}` }]
  },
  apis: ['./server.js']
});

app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));

/**
 * @openapi
 * /api/subscriptions:
 *   get:
 *     summary: Отримати список усіх абонементів та зон
 *     tags: [Subscriptions & Orders]
 *     responses:
 *       200:
 *         description: Список абонементів
 */
app.get('/api/subscriptions', async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request().query(`
      SELECT
        s.SUB_ID,
        s.TITLE,
        s.PRICE,
        s.AVAILABLE_SLOTS,
        s.PROVIDER,
        s.ZONE_ID,
        s.DESCRIPTION,
        z.NAME AS ZONE_NAME,
        z.INFO AS ZONE_INFO
      FROM dbo.Subscriptions AS s
      LEFT JOIN dbo.Zones AS z ON s.ZONE_ID = z.ZONE_ID
      ORDER BY s.SUB_ID;
    `);
    res.json(result.recordset);
  } catch (err) {
    res.status(500).json({ error: 'Помилка отримання списку абонементів', details: err.message });
  }
});

/**
 * @openapi
 * /api/subscriptions/{id}/details:
 *   get:
 *     summary: Отримати детальну інформацію про абонемент без дублювання та список його замовлень
 *     tags: [Subscriptions & Orders]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Дані абонемента та масив замовлень
 *       404:
 *         description: Абонемент не знайдено
 */
app.get('/api/subscriptions/:id/details', async (req, res) => {
  const subId = Number(req.params.id);
  if (!Number.isInteger(subId) || subId <= 0) {
    return res.status(400).json({ error: 'Некоректний ідентифікатор абонемента (SUB_ID)' });
  }

  try {
    const pool = await getPool();

    const subResult = await pool
      .request()
      .input('subId', sql.Int, subId)
      .query(`
        SELECT
          s.SUB_ID,
          s.TITLE,
          s.PRICE,
          s.AVAILABLE_SLOTS,
          s.PROVIDER,
          s.ZONE_ID,
          s.DESCRIPTION,
          z.NAME AS ZONE_NAME,
          z.INFO AS ZONE_INFO
        FROM dbo.Subscriptions AS s
        LEFT JOIN dbo.Zones AS z ON s.ZONE_ID = z.ZONE_ID
        WHERE s.SUB_ID = @subId;
      `);

    if (subResult.recordset.length === 0) {
      return res.status(404).json({ error: `Абонемент з SUB_ID = ${subId} не знайдено` });
    }

    const ordersResult = await pool
      .request()
      .input('subId', sql.Int, subId)
      .query(`
        SELECT
          ORDER_ID,
          CONTRACT_NO,
          SUB_ID,
          ORDER_DATE,
          QUANTITY
        FROM dbo.ClientOrders
        WHERE SUB_ID = @subId
        ORDER BY ORDER_ID;
      `);

    res.json({
      subscription: subResult.recordset[0],
      ordersCount: ordersResult.recordset.length,
      orders: ordersResult.recordset
    });
  } catch (err) {
    res.status(500).json({ error: 'Помилка отримання деталей абонемента', details: err.message });
  }
});

/**
 * @openapi
 * /api/subscriptions/update-slots-description:
 *   post:
 *     summary: Виконати збережену процедуру usp_UpdateSubscriptionSlotsDescription
 *     tags: [Stored Procedure]
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               minSlots:
 *                 type: integer
 *                 example: 10
 *               maxSlots:
 *                 type: integer
 *                 example: 80
 *     responses:
 *       200:
 *         description: Процедуру виконано, повертає оновлені абонементи
 */
app.post('/api/subscriptions/update-slots-description', async (req, res) => {
  try {
    const pool = await getPool();
    const request = pool.request();

    // Якщо у запиті передано параметри — передаємо їх у процедуру, інакше викликаємо без параметрів
    if (req.body && req.body.minSlots !== undefined) {
      request.input('MinSlots', sql.Int, Number(req.body.minSlots));
    }
    if (req.body && req.body.maxSlots !== undefined) {
      request.input('MaxSlots', sql.Int, Number(req.body.maxSlots));
    }

    await request.execute('dbo.usp_UpdateSubscriptionSlotsDescription');

    const updatedRows = await pool.request().query(`
      SELECT SUB_ID, TITLE, AVAILABLE_SLOTS, DESCRIPTION
      FROM dbo.Subscriptions
      ORDER BY SUB_ID;
    `);

    res.json({
      message: 'Збережену процедуру usp_UpdateSubscriptionSlotsDescription успішно виконано',
      subscriptions: updatedRows.recordset
    });
  } catch (err) {
    res.status(400).json({
      error: 'Помилка під час виконання процедури usp_UpdateSubscriptionSlotsDescription',
      sqlNumber: err.number,
      sqlMessage: err.message
    });
  }
});

/**
 * @openapi
 * /api/reports/providers-count:
 *   get:
 *     summary: Викликати скалярну функцію ufn_CountProvidersByPriceAndZone
 *     tags: [Functions (Lab 1)]
 *     parameters:
 *       - in: query
 *         name: minPrice
 *         required: true
 *         schema:
 *           type: number
 *           example: 2000
 *       - in: query
 *         name: zoneId
 *         required: true
 *         schema:
 *           type: number
 *           example: 2
 *     responses:
 *       200:
 *         description: Результат скалярної функції
 */
app.get('/api/reports/providers-count', async (req, res) => {
  const minPrice = Number(req.query.minPrice);
  const zoneId = Number(req.query.zoneId);

  if (Number.isNaN(minPrice) || Number.isNaN(zoneId)) {
    return res.status(400).json({ error: 'Параметри minPrice та zoneId мають бути числовими' });
  }

  try {
    const pool = await getPool();
    const result = await pool
      .request()
      .input('minPrice', sql.Float, minPrice)
      .input('zoneId', sql.Decimal(4, 0), zoneId)
      .query(`
        SELECT dbo.ufn_CountProvidersByPriceAndZone(@minPrice, @zoneId) AS ProvidersResult;
      `);

    res.json({
      minPrice,
      zoneId,
      result: result.recordset[0].ProvidersResult
    });
  } catch (err) {
    res.status(400).json({
      error: 'Помилка виконання скалярної функції ufn_CountProvidersByPriceAndZone',
      sqlNumber: err.number,
      sqlMessage: err.message
    });
  }
});

/**
 * @openapi
 * /api/reports/zone-orders:
 *   get:
 *     summary: Викликати табличну функцію fn_GetEveryIthZoneOrder
 *     tags: [Functions (Lab 1)]
 *     parameters:
 *       - in: query
 *         name: zoneId
 *         required: true
 *         schema:
 *           type: number
 *           example: 1
 *       - in: query
 *         name: step
 *         required: true
 *         schema:
 *           type: integer
 *           example: 2
 *     responses:
 *       200:
 *         description: Рядки, повернуті табличною функцією
 */
app.get('/api/reports/zone-orders', async (req, res) => {
  const zoneId = Number(req.query.zoneId);
  const step = Number(req.query.step);

  if (Number.isNaN(zoneId) || !Number.isInteger(step) || step <= 0) {
    return res.status(400).json({ error: 'Параметр zoneId має бути числовим, а step — додатним цілим числом' });
  }

  try {
    const pool = await getPool();
    const result = await pool
      .request()
      .input('zoneId', sql.Decimal(4, 0), zoneId)
      .input('step', sql.Int, step)
      .query(`
        SELECT *
        FROM dbo.fn_GetEveryIthZoneOrder(@zoneId, @step);
      `);

    res.json({
      zoneId,
      step,
      count: result.recordset.length,
      rows: result.recordset
    });
  } catch (err) {
    res.status(400).json({
      error: 'Помилка виконання табличної функції fn_GetEveryIthZoneOrder',
      sqlNumber: err.number,
      sqlMessage: err.message
    });
  }
});

/**
 * @openapi
 * /api/orders:
 *   post:
 *     summary: Додати замовлення у ClientOrders з обробкою виключень тригерів/обмежень БД
 *     tags: [Subscriptions & Orders]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [orderId, contractNo, subId, orderDate, quantity]
 *             properties:
 *               orderId:
 *                 type: integer
 *                 example: 6001
 *               contractNo:
 *                 type: integer
 *                 example: 3001
 *               subId:
 *                 type: integer
 *                 example: 101
 *               orderDate:
 *                 type: string
 *                 format: date
 *                 example: "2026-12-05"
 *               quantity:
 *                 type: integer
 *                 example: 1
 *     responses:
 *       201:
 *         description: Замовлення додано
 *       400:
 *         description: Помилка валідації або виключення з боку БД (наприклад, ліміт 100 продажів)
 */
app.post('/api/orders', async (req, res) => {
  const { orderId, contractNo, subId, orderDate, quantity } = req.body;

  if (
    !Number.isInteger(Number(orderId)) ||
    !Number.isInteger(Number(contractNo)) ||
    !Number.isInteger(Number(subId)) ||
    !orderDate ||
    !Number.isInteger(Number(quantity))
  ) {
    return res.status(400).json({
      error: 'Передайте коректні поля: orderId, contractNo, subId, orderDate (YYYY-MM-DD), quantity'
    });
  }

  try {
    const pool = await getPool();
    await pool
      .request()
      .input('orderId', sql.Int, Number(orderId))
      .input('contractNo', sql.Int, Number(contractNo))
      .input('subId', sql.Int, Number(subId))
      .input('orderDate', sql.Date, orderDate)
      .input('quantity', sql.Int, Number(quantity))
      .query(`
        INSERT INTO dbo.ClientOrders (ORDER_ID, CONTRACT_NO, SUB_ID, ORDER_DATE, QUANTITY)
        VALUES (@orderId, @contractNo, @subId, @orderDate, @quantity);
      `);

    res.status(201).json({
      message: 'Замовлення успішно додано до ClientOrders',
      order: {
        ORDER_ID: Number(orderId),
        CONTRACT_NO: Number(contractNo),
        SUB_ID: Number(subId),
        ORDER_DATE: orderDate,
        QUANTITY: Number(quantity)
      }
    });
  } catch (err) {
    // Перехоплення користувацьких/системних виключень з БД (RAISERROR / THROW / тригери / обмеження)
    res.status(400).json({
      error: 'Операцію відхилено сервером бази даних',
      sqlErrorNumber: err.number,
      sqlMessage: err.message
    });
  }
});

app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
  console.log(`Swagger UI available at http://localhost:${PORT}/api-docs`);
});