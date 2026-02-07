/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import {
  ConflictException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { CreateProductDto } from './dto/create-product.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, QueryFailedError, Repository } from 'typeorm';
import { PaginationDto } from 'src/common/dtos/pagination.dto';
import { validate } from 'uuid';
import { Product, ProductImage } from './entities';

@Injectable()
export class ProductsService {
  private readonly logger = new Logger('ProductsService');

  constructor(
    @InjectRepository(Product)
    private readonly productsRepository: Repository<Product>,

    @InjectRepository(ProductImage)
    private readonly productImageRepository: Repository<ProductImage>,

    private readonly dataSource: DataSource,
  ) {}

  async create(createProductDto: CreateProductDto) {
    try {
      const { images = [], ...productDetails } = createProductDto;

      const newProduct = this.productsRepository.create({
        ...productDetails,
        images: images.map((url) =>
          this.productImageRepository.create({ url: url }),
        ),
      });

      await this.productsRepository.save(newProduct);

      return { ...newProduct, images };
    } catch (error) {
      this.handleExceptions(error);
    }
  }

  async findAll(paginationDto: PaginationDto) {
    try {
      const { limit = 100, offset = 0 } = paginationDto;
      const products = await this.productsRepository.find({
        take: limit,
        skip: offset,
        relations: { images: true },
      });

      return products.map(({ images, ...product }) => ({
        ...product,
        images: images?.map((img) => img.url),
      }));
    } catch (error) {
      this.handleExceptions(error, "Can't find products due to unknown error");
    }
  }

  async findOne(searchTerm: string): Promise<Product> {
    let product: Product | null = null;

    if (validate(searchTerm)) {
      product = await this.productsRepository.findOneBy({ id: searchTerm });
    } else {
      const query = this.productsRepository.createQueryBuilder();

      product = await query
        .where(`UPPER(title)=:title or slug=:slug`, {
          title: searchTerm.toUpperCase(),
          slug: searchTerm.toLowerCase(),
        })
        .leftJoinAndSelect('Product.images', 'ProductImage')
        .getOne();
    }

    if (!product)
      throw new NotFoundException(`Product with id ${searchTerm} not found`);

    return product;
  }

  async findOnePlain(term: string) {
    const { images = [], ...rest } = await this.findOne(term);
    return {
      ...rest,
      images: images.map((image) => image.url),
    };
  }

  async update(id: string, updateProductDto: UpdateProductDto) {
    const { images: imagesFromDto, ...productDetails } = updateProductDto;

    const product = await this.productsRepository.preload({
      id,
      ...productDetails,
    });

    if (!product)
      throw new NotFoundException(`Product with id ${id} not found`);

    const queryRunner = this.dataSource.createQueryRunner();

    try {
      await queryRunner.connect();
      await queryRunner.startTransaction();

      if (imagesFromDto) {
        await queryRunner.manager.delete(ProductImage, { product: { id } });
        product.images = imagesFromDto.map((url) =>
          this.productImageRepository.create({ url: url }),
        );
      }

      await queryRunner.manager.save(product);

      await queryRunner.commitTransaction();

      return await this.findOnePlain(id);
    } catch (error) {
      await queryRunner.rollbackTransaction();
      this.handleExceptions(error, "Can't update product due to unknown error");
    } finally {
      await queryRunner.release();
    }
  }

  async remove(id: string) {
    try {
      await this.findOne(id);
      await this.productsRepository.delete({ id });
    } catch (error) {
      this.handleExceptions(error, "Can't delete product due to unknown error");
    }
  }

  private handleExceptions(error: any, message?: string) {
    if (error instanceof HttpException) throw error;

    if (!(error instanceof QueryFailedError)) {
      this.logger.error(error);
      throw new InternalServerErrorException(
        message || 'Unexpected error, check server logs',
      );
    }

    if (error.driverError.code === '23505')
      throw new ConflictException(error.driverError.detail);
  }
}
